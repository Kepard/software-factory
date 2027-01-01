import { cpus, totalmem, freemem, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { existsSync, readFileSync, readdirSync, statfsSync, lstatSync } from "node:fs";
import { adapters, descendants, output, processTable, type Row, type Agent } from "./adapters";
import { localStamp } from "../mods/factory-panel/countdown.js";
import { listen, live, projects } from "./live";
import { resumeReview } from "../../fleet/quality";
import { down } from "../../fleet/scheduler";
import { project as fleetProject } from "../../fleet/state";
import { github } from "../../fleet/tracker";
import { backlog, parseIssues, type Issue } from "../../fleet/tasks";

export function repository(url: string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url);
  if (!match || match[1]!.split("/").some((part) => part === "." || part === "..")) return;
  return match[1];
}

const fmt = (n: number) => Math.round((n / 1024 ** 3) * 10) / 10 + " GB";
const pct = (n: number) => Math.round(100 * n) + "%";
const git = (cwd: string, ...args: string[]) => output(["git", "--no-optional-locks", ...args], cwd);
const gh = async (repo: string, args: string[]) => JSON.parse(await output(["gh", ...args, "-R", repo], tmpdir()));
const simple = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, 200);
type Request = { cwd: string; agents: Agent[]; roots: string[]; section: string };
type Group = { title: string; rows: Row[]; error?: boolean };

async function resources(cwd: string) {
  const cpu = () =>
    cpus().reduce(
      ([idle, all], c) => [idle! + c.times.idle, all! + Object.values(c.times).reduce((a, b) => a + b, 0)],
      [0, 0],
    );
  const start = cpu();
  await Bun.sleep(200);
  const end = cpu();
  const disk = statfsSync(cwd);
  let available = freemem();
  if (process.platform === "linux") {
    const kB = /MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))?.[1];
    if (kB) available = Number(kB) * 1024;
  }
  return [
    ["CPU", pct(1 - (end[0]! - start[0]!) / Math.max(1, end[1]! - start[1]!))],
    ["RAM", pct(1 - available / totalmem()), fmt(totalmem() - available) + " of " + fmt(totalmem())],
    ["Disk", pct(1 - disk.bfree / disk.blocks), fmt(disk.bavail * disk.bsize) + " free"],
  ];
}

export function sessionRows(agents: Agent[], table: string) {
  const stats = new Map<number, [number, number]>();
  for (const line of table.trim().split("\n")) {
    const [pid, , rss, load] = line.trim().split(/\s+/).map(Number);
    if (pid) stats.set(pid, [rss || 0, load || 0]);
  }
  return agents.map((a) => {
    const tree = a.pid ? descendants(table, a.pid) : undefined;
    let kb = 0;
    let cpu = 0;
    if (tree) {
      for (const pid of tree) {
        const entry = stats.get(pid);
        if (entry) {
          kb += entry[0];
          cpu += entry[1];
        }
      }
    }
    const adapter = adapters.find((x) => x.match.test(a.app));
    const tokens = adapter?.tokens?.(a, table);
    return [
      (a.name || a.id) + " · " + (adapter?.name ?? a.app),
      Number.isFinite(tokens) ? tokens.toLocaleString("en-US") + " tokens" : "Tokens unavailable",
      kb ? Math.round(kb / 1024) + " MB  ·  " + cpu.toFixed(1) + "% CPU avg · local tree" : "Process usage unavailable",
    ] as Row;
  });
}

async function usage(agents: Agent[]): Promise<Group[]> {
  const table = processTable();
  const rows = sessionRows(agents, table);
  const accounts = await Promise.all(
    adapters.map(async (a) => {
      const matched = agents.filter((t) => a.match.test(t.app));
      const title = a.name + " · shared quota";
      try {
        const entries = await a.quota(matched, table);
        return { title, rows: entries.length ? entries : ([["Unavailable", ""]] as Row[]) };
      } catch {
        return { title, rows: [], error: true };
      }
    }),
  );
  return [{ title: "Sessions", rows }, ...accounts];
}

export function schedules(source: string, file: string, now = Date.now()) {
  const workflow = Bun.YAML.parse(source) as any;
  const rows: Row[] = [];
  for (const entry of workflow?.on?.schedule ?? []) {
    if (typeof entry.cron !== "string") continue;
    const zone = entry.timezone || "UTC";
    const next = Bun.cron.parse(entry.cron, now, { tz: zone });
    rows.push([
      simple(String(workflow.name || file)),
      simple(entry.cron),
      next ? "Next " + localStamp(next.getTime()) : "Next run unavailable",
    ]);
  }
  return rows;
}

function cron(root: string) {
  const path = join(root, ".github/workflows");
  const rows: Row[] = [];
  if (!existsSync(path)) return rows;
  for (const file of readdirSync(path).filter((f) => /\.ya?ml$/.test(f))) {
    const p = join(path, file);
    if (!lstatSync(p).isFile() || lstatSync(p).size > 512 * 1024) throw Error("Workflow unavailable.");
    rows.push(...schedules(readFileSync(p, "utf8"), file));
  }
  return rows;
}

export function issueRows(repo: string, issues: Issue[]): Row[] {
  const { tasks } = parseIssues(issues);
  return backlog(tasks).map(({ task, state, reason }) => [
    simple(task.title),
    state,
    repo + "#" + task.number + " · " + task.id + (reason ? " · " + simple(reason) : ""),
  ]);
}

export function ciRows(repo: string, prs: any[]): Row[] {
  return prs.flatMap((p) => [
    [repo + "#" + p.number, p.reviewDecision || "No review"],
    ...(p.statusCheckRollup ?? []).map((r: any) => [
      simple(r.name || r.context || "Check"),
      r.conclusion || r.state || r.status || "Unavailable",
      repo + "#" + p.number,
    ]),
  ]);
}

async function project(root: string, section: string): Promise<Group[]> {
  const repo = repository(await git(root, "remote", "get-url", "origin").catch(() => ""));
  const label = repo ?? basename(root);
  const group = async (name: string, fn: () => Promise<Row[]>): Promise<Group> => {
    const title = label + " · " + name;
    try {
      return { title, rows: await fn() };
    } catch {
      return { title, rows: [], error: true };
    }
  };
  if (section === "commits") {
    return [
      await group("Recent commits", async () => {
        const log = await git(root, "log", "-8", "--format=%h%x09%ct%x09%s");
        return log.split("\n").map((line) => {
          const [hash, seconds, ...subject] = line.split("\t");
          return [simple(subject.join(" ")), hash!, localStamp(Number(seconds) * 1000)] as Row;
        });
      }),
    ];
  }
  const runs = async (scheduled = false): Promise<Row[]> => {
    const data = await gh(repo!, [
      "run", "list", "--limit", "6",
      "--json", "displayTitle,status,conclusion,createdAt,workflowName,event",
      ...(scheduled ? ["--event", "schedule"] : []),
    ]);
    return data.map((r: any) => [simple(r.workflowName || r.displayTitle), r.conclusion || r.status, localStamp(r.createdAt)]);
  };
  if (section === "cron") {
    const local = await group("Schedules", async () => cron(root));
    if (!local.rows.length) return [local];
    return [
      local,
      repo ? await group("Scheduled runs", () => runs(true)) : { title: label + " · Scheduled runs", rows: [], error: true },
    ];
  }
  if (!repo) return [{ title: label, rows: [["No GitHub origin", ""]] }];
  if (section === "quality") {
    return Promise.all([
      group("CI runs", () => runs()),
      group("Review & checks", async () => {
        const data = await gh(repo, ["pr", "list", "--limit", "100", "--json", "number,reviewDecision,statusCheckRollup"]);
        return ciRows(repo, data);
      }),
    ]);
  }
  return Promise.all([
    group("Backlog", async () => issueRows(repo, await github(root).issues())),
    group("Open issues", async () => {
      const items = await gh(repo, ["issue", "list", "--state", "open", "--limit", "100", "--json", "number,title,labels"]);
      return items
        .filter((i: any) => !i.labels.some((l: any) => l.name === "fleet" && /^T\d+ /.test(i.title)))
        .map((i: any) => [simple(i.title), "#" + i.number]);
    }),
    group("Open PRs", async () => {
      const items = await gh(repo, ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,title"]);
      return items.map((i: any) => [simple(i.title), "#" + i.number]);
    }),
  ]);
}

export async function collect(input: Request) {
  if (input.section === "resources") return resources(input.cwd);
  if (input.section === "usage") return usage(input.agents);
  const roots = projects(input.roots);
  if (!roots.length) return [{ title: "Projects", rows: [["No local Git repository", ""]] }];
  return (await Promise.all(roots.map((p) => project(p.root, input.section)))).flat();
}

async function main() {
  const [action, value] = Bun.argv.slice(2);
  if (action === "listen") {
    const { names, versions } = JSON.parse(value!);
    return listen(names, versions);
  }
  if (action === "live") return live(JSON.parse(value!).roots);
  if (action === "collect") return collect(JSON.parse(value!));
  if (action === "collect-batch") {
    const req = JSON.parse(value!) as { cwd: string; agents: Agent[]; roots: string[]; sections: string[] };
    const entries = await Promise.all(
      req.sections.map(async (section) => {
        try {
          return [section, { data: await collect({ ...req, section }) }] as const;
        } catch {
          return [section, { error: true }] as const;
        }
      }),
    );
    return Object.fromEntries(entries);
  }
  if (action === "down") {
    const { root } = JSON.parse(value!);
    return { stopped: await down(fleetProject(root)) };
  }
  if (action === "resume") {
    const { root, id } = JSON.parse(value!);
    return { message: await resumeReview(fleetProject(root), id, "Resumed from Factory panel") };
  }
  throw Error("Unknown request");
}
if (import.meta.main) {
  try {
    console.log(JSON.stringify(await main()));
  } catch {
    console.error("Could not complete the factory request.");
    process.exitCode = 1;
  }
}
