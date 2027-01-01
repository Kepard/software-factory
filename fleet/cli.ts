import { parseArgs } from "node:util";
import { adapter, installTemplates, isRole, loadConfig, roles, templateName } from "./config";
import { connectedMachines, launchTemplate, rpc } from "./hc";
import { merge, resumeReview, runChecks, startReview } from "./quality";
import { collect, complete, down, ready, startBuilder, up } from "./scheduler";
import { nameOf, project, signalAttention, Store, workers, type Project } from "./state";
import { isLocal } from "./sync";
import { parseIssues } from "./tasks";
import { github, tracker } from "./tracker";

function version(tool: string) {
  const result = Bun.spawnSync([tool, "--version"], { timeout: 5000 });
  if (!result.success) throw new Error("Cannot run " + tool + " --version.");
  return result.stdout.toString().trim().split(/\r?\n/)[0]!;
}

async function setup() {
  let failures = 0;
  async function check(name: string, fn: () => string | Promise<string>) {
    try {
      console.log("Ready", name, await fn());
    } catch (error) {
      failures++;
      console.error("Unavailable", name, error instanceof Error ? error.message : error);
    }
  }

  await check("Git", () => version("git"));
  await check("GitHub CLI", () => version("gh"));
  await check("Bun", () => {
    if (!Bun.semver.satisfies(Bun.version, ">=1.3.0")) throw new Error("Install Bun 1.3+.");
    return Bun.version;
  });
  await check("herdr-core", () => version("hc"));
  await check("hc server", async () => (await rpc("server.status")).version);

  const config = await loadConfig();
  await check("fleet.config.json", async () => {
    for (const agent of new Set(Object.values(config.roles))) {
      await check(agent, () => version(config.agents[agent]!.executable ?? agent));
    }
    return roles.map((r) => `${r}=${config.roles[r]}`).join(" ");
  });

  const online = await connectedMachines();
  const remotes = (config.machines ?? []).filter((m) => !isLocal(m) && online.includes(m));
  await check("hc templates", async () => {
    const installed = await installTemplates(config, remotes);
    const targets = ["local", ...remotes].join(", ");
    return `${installed.length} templates installed (${targets})`;
  });

  if (failures) process.exitCode = 1;
}

async function view(p: Project) {
  const [{ state }, list, issues] = await Promise.all([
    new Store(p.fleet).read(),
    workers(p, true),
    github(p.root).issues(),
  ]);
  const tasks = parseIssues(issues).tasks;
  console.log(p.slug, state.branch ?? "", state.spec ?? "");
  for (const t of list.filter((t) => t.state === "live")) {
    console.log(" ", t.name ?? t.address, t.address, t.labels.role ?? "", t.status?.state ?? "live");
  }
  console.log("Ready:", ready(tasks, state).map((t) => t.id).join(" ") || "none");
  for (const j of Object.values(state.jobs)) {
    const phase = j.end
      ? "finished"
      : j.merged
        ? "merged"
        : j.parked
          ? "parked: " + j.parked
          : j.checks?.passed
            ? "checks passed"
            : j.checks
              ? "checks failed"
              : j.review?.verdict === "reject"
                ? "rejected: " + j.review.summary
                : j.review?.verdict === "approve"
                  ? "approved"
                  : j.reviewer
                    ? "in review"
                    : "building";
    console.log(" ", j.id, j.issue, j.machine, j.agent, phase);
  }
  for (const e of state.events.slice(-5)) console.log(" ·", e.text);
}

async function showPanel(demo = false) {
  for (const args of [["layout.show", "--id", "factory-dock"], [demo ? "factory-panel.demo" : "factory-panel.live"]]) {
    const child = Bun.spawn(["herdr-app", "do", ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    if ((await child.exited) !== 0) throw Error("Open Herdr with the custom layout or use view --once.");
  }
}

async function run(args: string[]) {
  const [action, first, second] = args;
  if (action === "setup") return setup();
  if (action === "backlog" || action === "track") return tracker(args);
  if (action === "view" && args.includes("--demo")) {
    if (!args.includes("--once")) return showPanel(true);
    const mod = await import(import.meta.dir + "/../herdr/mods/factory-panel/model.js");
    return mod.demoText();
  }

  const p = project();
  if (action === "view" && !first) return showPanel();
  if (action === "view" && first === "--once") return view(p);
  if (action === "up" && first) {
    const address = await up(p, first);
    return "Lead started at " + address;
  }
  if (action === "down") return "Stopped " + ((await down(p)).join(", ") || "none");
  if (action === "attention") {
    await signalAttention(p, args.slice(1).join(" "));
    return first ? "Signaled attention." : "Cleared attention.";
  }
  if (action === "collect" && first) return "Collected " + first + " at " + (await collect(p, first));
  if (action === "check" && first) return runChecks(p, first);
  if (action === "merge" && first) return merge(p, first);
  if (action === "finish" && first) return complete(p, first);
  if (action === "resume-review" && first && second === "--why" && args[3]) {
    return resumeReview(p, first, args.slice(3).join(" "));
  }
  if (action === "start" && first && isRole(first)) {
    const { values, positionals } = parseArgs({
      args: args.slice(2),
      allowPositionals: true,
      options: {
        task: { type: "string" },
        agent: { type: "string" },
        on: { type: "string" },
        feature: { type: "boolean" },
      },
    });
    if (first === "builder" && values.task) {
      return startBuilder(p, values.task, { agent: values.agent, machine: values.on });
    }
    if (first === "reviewer" && (values.task || values.feature)) {
      return startReview(p, values.task ?? "feature", values.agent);
    }
    if (positionals.length) {
      const config = await loadConfig();
      const { agent } = adapter(config, first, values.agent);
      return launchTemplate({
        name: nameOf(p, first),
        cwd: p.root,
        template: templateName(config, first, values.agent),
        prompt: positionals.join(" "),
        machine: values.on,
        labels: { fleet: p.fleet, role: first, task: "manual", agent },
      });
    }
  }
  throw Error(
    "Use setup, backlog, track, up, start, collect, check, merge, finish, resume-review, attention, view, or down.",
  );
}

try {
  const result = await run(Bun.argv.slice(2));
  if (result) console.log(result);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
