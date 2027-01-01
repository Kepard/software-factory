import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapter, loadConfig, templateName } from "./config";
import { launchTemplate, stopTerminal } from "./hc";
import { event, nameOf, Store, workers, type Project, type State } from "./state";
import { isLocal, localMachine, pickMachine, pullBundle, pushBundle, removeRemoteWorktree } from "./sync";
import { backlog, parseIssues, type Task } from "./tasks";
import { finish, git, github, rememberBase } from "./tracker";

export function feature(root: string) {
  const branch = git(root, "symbolic-ref", "--short", "HEAD");
  if (["main", "master", "fleet-setup"].includes(branch) || /^T\d+$/.test(branch)) {
    throw Error("Switch to a feature branch first.");
  }
  return branch;
}

export function ready(tasks: Task[], s: State) {
  const active = Object.values(s.jobs).filter((j) => !j.end && j.id !== "feature");
  const norm = (x: string) => resolve("/", x.replaceAll("\\", "/")) + "/";
  return backlog(tasks)
    .filter(
      ({ rank, task: t }) =>
        rank === 0 &&
        !s.jobs[t.id]?.end &&
        (!s.spec || s.spec === t.spec) &&
        !active.some(
          (j) =>
            j.id === t.id ||
            !t.parallel ||
            !j.parallel ||
            j.files.some((f) => t.files.some((g) => norm(f).startsWith(norm(g)) || norm(g).startsWith(norm(f)))),
        ),
    )
    .map((x) => x.task);
}

export function worktreePath(p: Project, id: string) {
  return resolve(p.main, "..", "." + p.fleet + "-" + id);
}

export async function startBuilder(
  p: Project,
  id: string,
  opts: { agent?: string; machine?: string } = {},
) {
  const target = feature(p.root);
  const store = new Store(p.fleet);
  const api = github(p.root);
  const { tasks, byId } = parseIssues(await api.issues());
  const task = byId.get(id);
  if (!task?.number) throw Error("Unknown task: " + id);

  const { state } = await store.read();
  const existing = state.jobs[id];
  if (existing && !existing.end) {
    throw Error(id + " is already active on " + existing.machine + " (" + (existing.builder ?? "unassigned") + ").");
  }
  if (!ready(tasks, state).some((t) => t.id === id)) {
    throw Error(id + " is held, dependent, or overlaps files with an active task.");
  }

  const config = await loadConfig();
  const { agent } = adapter(config, "builder", opts.agent ?? task.agent);
  const machine = await pickMachine(config, state.jobs, opts.machine);
  const remote = !isLocal(machine);

  const cwd = worktreePath(p, id);
  if (!existsSync(cwd)) {
    const base = rememberBase(p.root, id);
    git(p.root, "worktree", "add", "-b", id, cwd, base);
  }

  const remoteCwd = remote ? await pushBundle(p, machine, id, cwd) : undefined;
  const issue = api.repo + "#" + task.number;
  const leadAddr = process.env.HC_TERMINAL_ID;
  const prompt = [
    `Task ${id} (${issue}): ${task.title}`,
    `Branch: ${id} (target: ${target})`,
    `Files: ${task.files.join(", ")}`,
    `Work: ${task.do}`,
    `Focused check: ${task.check}`,
    leadAddr ? `Report back with: hc send ${leadAddr} "<summary, commit SHA, test results>"` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const address = await launchTemplate({
    name: nameOf(p, id.toLowerCase()),
    cwd: remoteCwd ?? cwd,
    template: templateName(config, "builder", opts.agent ?? task.agent),
    prompt,
    machine: remote ? machine : undefined,
    labels: { fleet: p.fleet, role: "builder", task: id, agent },
  });

  await store.update((s) => {
    s.spec = task.spec;
    s.branch = target;
    s.jobs[id] = {
      id,
      issue,
      title: task.title,
      agent,
      machine: remote ? machine : localMachine(),
      cwd,
      remoteCwd,
      target,
      files: task.files,
      parallel: !!task.parallel,
      builder: address,
      start: Date.now(),
      retries: 0,
    };
    event(s, `Started ${id} on ${machine} (${address})`);
  });
  return address;
}

export async function collect(p: Project, id: string) {
  const store = new Store(p.fleet);
  const { state } = await store.read();
  const job = state.jobs[id];
  if (!job) throw Error("Unknown job: " + id);
  if (!job.remoteCwd || isLocal(job.machine)) return git(job.cwd, "rev-parse", "HEAD");
  const head = await pullBundle(job.machine, job.remoteCwd, job.cwd);
  await store.update((s) => event(s, `Collected ${id} from ${job.machine} (${head.slice(0, 7)})`));
  return head;
}

export async function complete(p: Project, id: string) {
  const store = new Store(p.fleet);
  const api = github(p.root);
  const { tasks } = parseIssues(await api.issues());
  const task = tasks.find((t) => [t.id, "#" + t.number, api.repo + "#" + t.number].includes(id));
  if (!task) throw Error("Unknown task: " + id);

  const { state } = await store.read();
  const job = state.jobs[task.id];
  if (!job || job.target !== feature(p.root)) throw Error("No active task " + task.id + " on this branch.");
  if (job.end) return job.issue + " already finished.";

  const head = git(p.root, "rev-parse", "refs/heads/" + job.id);
  if (job.merged !== head) throw Error("Merge " + job.id + " first.");

  const result = await finish(api, p.root, job.issue, job.id);
  const list = await workers(p);
  await Promise.all(list.filter((t) => t.labels.task === job.id).map((t) => stopTerminal(t.address)));

  let kept = false;
  if (existsSync(job.cwd)) {
    if (git(job.cwd, "status", "--porcelain")) kept = true;
    else git(p.root, "worktree", "remove", job.cwd);
  }
  if (job.remoteCwd && !isLocal(job.machine)) {
    await removeRemoteWorktree(p, job.machine, job.remoteCwd);
  }

  await store.update((s) => {
    s.jobs[job.id]!.end = Date.now();
    event(s, result);
  });
  return result + (kept ? " Kept uncommitted files in " + job.cwd : "");
}

export async function up(p: Project, path: string) {
  const branch = feature(p.root);
  const spec = /^specs\/([a-z0-9][a-z0-9_-]*)\/?$/.exec(path)?.[1];
  if (!spec || !existsSync(join(p.root, path, "spec.md"))) {
    throw Error("Specify an existing spec folder such as specs/001-fleet.");
  }
  const store = new Store(p.fleet);
  await store.update((s) => {
    if ((s.spec && s.spec !== spec) || (s.branch && s.branch !== branch)) {
      if (Object.values(s.jobs).some((j) => !j.end)) throw Error("Finish active tasks first.");
      delete s.jobs.feature;
    }
    s.spec = spec;
    s.branch = branch;
  });

  const config = await loadConfig();
  const { agent } = adapter(config, "lead");
  const skill = resolve(import.meta.dir, "../.agents/skills/fleet/SKILL.md");
  return launchTemplate({
    name: nameOf(p, "lead"),
    cwd: p.root,
    template: templateName(config, "lead"),
    prompt: `Coordinate ${path} on ${branch}. Follow ${skill}. Never push.`,
    labels: { fleet: p.fleet, role: "lead", task: "system", agent },
  });
}

export async function down(p: Project) {
  const list = await workers(p);
  const live = list.filter((t) => t.state === "live");
  await Promise.all(live.map((t) => stopTerminal(t.address)));
  await new Store(p.fleet).update((s) => {
    if (live.length) event(s, "Stopped " + live.map((t) => t.address).join(", "));
  });
  return live.map((t) => t.address);
}
