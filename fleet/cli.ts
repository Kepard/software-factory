import { parseArgs } from "node:util";
import { instructions, isRole, roles } from "./config";
import { launch, loadConfig, stop } from "./adapters";
import { rpc } from "./hc";
import { answer, decide, enqueue, flush, post } from "./messages";
import { check, merge, review } from "./quality";
import { build, complete, ready, up } from "./scheduler";
import { authorize, clean, identity, nameOf, project, Store, workers, type Project } from "./state";
import { parseIssues } from "./tasks";
import { github, tracker } from "./tracker";
import { status, watchdog } from "./watchdog";

function version(tool: string) {
  const result = Bun.spawnSync([tool, "--version"], { timeout: 5000 });
  if (!result.success) throw new Error("Cannot run " + tool + " --version.");
  return result.stdout.toString().trim().split(/\r?\n/)[0]!;
}

async function setup() {
  let failures = 0;
  async function check(name: string, run: () => string | Promise<string>) {
    try {
      console.log("Ready", name, await run());
    } catch (error) {
      failures++;
      console.error("Unavailable", name, error instanceof Error ? error.message : error);
    }
  }

  await check("Git", () => version("git"));
  await check("GitHub CLI", () => version("gh"));
  await check("Bun", () => {
    if (!Bun.semver.satisfies(Bun.version, ">=1.3.0")) throw new Error("Install Bun 1.3 or later.");
    return Bun.version;
  });
  await check("herdr-core", () => version("hc"));
  await check("hc connection", async () => (await rpc("server.status")).version);
  await check("fleet.config.json", async () => {
    const config = await loadConfig();
    for (const agent of new Set(Object.values(config.roles))) {
      await check(agent, () => version(config.agents[agent]!.executable ?? agent));
    }
    return roles.map((role) => role + "=" + config.roles[role]).join(" ");
  });
  for (const role of roles) {
    await check("roles/" + role + ".md", async () => {
      await instructions(role);
      return "";
    });
  }
  if (failures) process.exitCode = 1;
}

async function view(p: Project) {
  const { state } = await new Store(p.fleet).read(),
    list = await workers(p, true);
  const api = github(p.root),
    tasks = parseIssues(await api.issues()).tasks;
  console.log(api.repo, state.branch ?? "", state.spec ?? "");
  for (const t of list) {
    const pulse = state.pulses[t.address];
    console.log(
      t.name,
      t.address,
      status(t, state, list, Date.now()),
      pulse ? pulse.progress + "% " + pulse.text : "",
    );
  }
  console.log(
    "Ready",
    ready(tasks, state)
      .map((t) => t.id)
      .join(" ") || "none",
  );
  for (const j of Object.values(state.jobs))
    console.log(
      j.issue,
      j.end ? "finished" : j.merged ? "merged" : "active",
      j.review ?? "",
      j.evidence?.passed ?? "",
    );
  for (const q of state.questions.filter((q) => !q.answer))
    console.log(
      q.id,
      q.from,
      q.onlyUser ? "user only" : "routine choice for the lead",
      q.text,
      q.why,
      q.options.map((x, i) => i + 1 + ". " + x).join(" | "),
    );
  for (const m of state.queue) console.log(m.uncertain ? "Check delivery" : "Queued", m.to);
  for (const e of state.events.slice(-5)) console.log(e.text);
}

async function showPanel(demo = false) {
  const command = async (...args: string[]) => {
    const child = Bun.spawn(["herdr-app", "do", ...args], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    if ((await child.exited) !== 0) throw Error("Open Herdr with the custom layout or use view --once.");
  };
  await command("layout.show", "--id", "factory-dock");
  await command(demo ? "factory-panel.demo" : "factory-panel.live");
}

async function run(args: string[]) {
  const [action, first, second] = args;
  if (action === "setup") return setup();
  if (action === "backlog" || (action === "track" && !args.includes("--create"))) return tracker(args);
  if (action === "view" && args.includes("--demo")) {
    if (!args.includes("--once")) return showPanel(true);
    const path = import.meta.dir + "/../herdr/mods/factory-panel/model.js";
    return (await import(path)).demoText();
  }
  const p = project(),
    store = new Store(p.fleet);
  if (action === "view" && !first) return showPanel();
  if (action === "view" && first === "--once") return view(p);
  if (action === "pulse" && first && second && args[3] === "--progress" && args[4])
    return post(p, { kind: "pulse", step: first, text: second, progress: Number(args[4]) });
  if (action === "report" && first) return post(p, { kind: "report", text: first });
  if (action === "ask" && first) {
    const { values } = parseArgs({
      args: args.slice(2),
      options: {
        why: { type: "string" },
        option: { type: "string", multiple: true },
        "only-user": { type: "boolean" },
      },
    });
    return post(p, {
      kind: "ask",
      text: first,
      why: values.why ?? "",
      options: values.option ?? [],
      onlyUser: !!values["only-user"],
    });
  }
  const actor = await identity(p);
  if (action === "watchdog" && (!actor || actor.labels.role === "watchdog")) return watchdog(p);
  authorize(actor);
  if (action === "track") return tracker(args);
  if (action === "up" && first) {
    await up(p, first);
    if (!actor && process.stdin.isTTY && process.stdout.isTTY) {
      try {
        await showPanel();
      } catch {
        console.warn("Open Factory with Ctrl+Alt+F in Herdr.");
      }
    }
    return view(p);
  }
  if (action === "down") return "Stopped " + (await stop(p)).join(", ");
  if (action === "decide" && first && second && args[3] === "--why" && args.length === 5) {
    await store.update((s) => decide(s, actor, first, second, args[4]!));
    await flush(store, await workers(p));
    return "Recorded lead decision " + first;
  }
  if (action === "answer" && first && second) {
    await store.update((s) => answer(s, actor, first, args.slice(2).join(" ")));
    await flush(store, await workers(p));
    return "Recorded " + first;
  }
  if (action === "send" && first && second) {
    const list = await workers(p);
    const short = /^[a-z0-9_-]{1,19}$/i.test(first) ? nameOf(p, first.toLowerCase()) : undefined;
    const t = list.find((t) => t.name === first || t.name === short) ?? list.find((t) => t.address === first);
    if (!t || t.labels.role === "watchdog") throw Error("No matching agent in this clone.");
    await store.update((s) => {
      s.reactions[t.address] = Date.now();
      enqueue(s, t.address, clean(args.slice(2).join(" ")));
    });
    await flush(store, list);
    return "Check delivery with hc read " + t.address;
  }
  if (action === "start" && first && isRole(first)) {
    const { values, positionals } = parseArgs({
      args: args.slice(2),
      allowPositionals: true,
      options: {
        task: { type: "string" },
        agent: { type: "string" },
        feature: { type: "boolean" },
      },
    });
    if (values.task && first === "builder") return build(p, values.task, values.agent);
    if ((values.task || values.feature) && first === "reviewer")
      return review(p, values.task ?? "feature", values.agent);
    if (!values.task && !values.feature && positionals.length)
      return launch(p, first, first, p.root, "manual", positionals.join(" "), values.agent);
  }
  if (action === "check" && first) return check(p, first);
  if (action === "merge" && first) return merge(p, first);
  if (action === "finish" && first) return complete(p, first);
  throw Error(
    "Use setup, track, backlog, up, start, view, pulse, ask, decide, answer, report, send, check, merge, finish, watchdog or down.",
  );
}

try {
  const result = await run(Bun.argv.slice(2));
  if (result) console.log(result);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
