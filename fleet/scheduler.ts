import { existsSync, mkdirSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapter, launch, loadConfig, stop } from "./adapters";
import { backlog, parseIssues, type Task } from "./tasks";
import { finish, git, github, rememberBase } from "./tracker";
import { event, project, Store, type Project, type State } from "./state";

export function feature(root: string) {
  const branch = git(root, "symbolic-ref", "--short", "HEAD");
  if (["main", "master", "fleet-setup"].includes(branch) || /^T\d+$/.test(branch))
    throw Error("Use a managed feature branch. Setup and main require separate approval.");
  return branch;
}
export function ready(tasks: Task[], s: State) {
  const active = Object.values(s.jobs).filter((j) => !j.end && j.id !== "feature");
  const path = (x: string) => resolve("/", x.replaceAll("\\", "/")) + "/";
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
            j.files.some((f) =>
              t.files.some((g) => path(f).startsWith(path(g)) || path(g).startsWith(path(f))),
            ),
        ),
    )
    .map((x) => x.task);
}

function directory(p: Project, id: string) {
  return resolve(p.main, "..", "." + p.fleet + "-" + id);
}

export function verifyTree(p: Project, id: string, cwd: string) {
  if (
    cwd !== directory(p, id) ||
    project(cwd).main !== p.main ||
    git(cwd, "symbolic-ref", "--short", "HEAD") !== id
  )
    throw Error("Wrong task worktree.");
}

export async function build(p: Project, id: string, override?: string) {
  const target = feature(p.root),
    store = new Store(p.fleet),
    api = github(p.root);
  const { byId, tasks } = parseIssues(await api.issues()),
    t = byId.get(id);
  if (!t || !t.number) throw Error("Unknown task.");
  const { agent } = adapter(await loadConfig(), "builder", override ?? t.agent);
  const cwd = directory(p, id),
    issue = api.repo + "#" + t.number;
  const lock = join(p.common, "fleet-start-" + id);
  mkdirSync(lock);
  try {
    const fresh = await store.update((s) => {
      if (s.branch && s.branch !== target) throw Error("Wrong feature branch.");
      const job = s.jobs[id];
      if (job && (job.target !== target || job.issue !== issue || job.end))
        throw Error("Task identity changed or task ended.");
      if (
        !ready(tasks, {
          ...s,
          jobs: Object.fromEntries(Object.entries(s.jobs).filter(([k]) => k !== id)),
        }).includes(t)
      )
        throw Error("Task is held, assigned, dependent or conflicts with active work.");
      s.spec = t.spec;
      s.branch = target;
      s.jobs[id] = job ?? {
        id,
        cwd,
        issue,
        agent,
        target,
        files: t.files,
        parallel: !!t.parallel,
        start: Date.now(),
      };
      return !job;
    });
    if (fresh) {
      let base: string | undefined;
      try {
        base = rememberBase(p.root, id);
        git(p.root, "worktree", "add", "-b", id, cwd, base);
      } catch (e) {
        if (base) git(p.root, "update-ref", "-d", "refs/fleet/base/" + id, base);
        await store.update((s) => {
          delete s.jobs[id];
        });
        throw e;
      }
    }
    verifyTree(p, id, cwd);
    return await launch(
      p,
      "builder",
      id.toLowerCase(),
      cwd,
      id,
      "Implement and test the approved work. Commit only this task on " +
        id +
        ". Target " +
        target +
        ". Task data: " +
        JSON.stringify({ issue, title: t.title, files: t.files, work: t.do, check: t.check }),
      agent,
      (s, a) => {
        const job = s.jobs[id]!;
        job.builder = a;
        job.agent = agent;
      },
    );
  } finally {
    rmdirSync(lock);
  }
}

export async function complete(p: Project, id: string) {
  const store = new Store(p.fleet),
    api = github(p.root);
  const { tasks } = parseIssues(await api.issues());
  const task = tasks.find((t) => [t.id, "#" + t.number, api.repo + "#" + t.number].includes(id));
  if (!task) throw Error("Unknown task.");
  const job = (await store.read()).state.jobs[task.id];
  if (!job || job.issue !== api.repo + "#" + task.number || job.target !== feature(p.root))
    throw Error("No matching task on this branch.");
  if (job.end) return job.issue + " already finished.";
  const head = git(p.root, "rev-parse", "refs/heads/" + job.id);
  if (!job.evidence?.passed || job.evidence.head !== head || job.approved !== head || job.merged !== head)
    throw Error("Merge the reviewed and tested task first.");
  const result = await finish(api, p.root, job.issue, job.id);
  await stop(p, job.id);
  let kept = false;
  if (existsSync(job.cwd)) {
    verifyTree(p, job.id, job.cwd);
    const local = git(job.cwd, "status", "--porcelain", "--untracked-files=all", "--ignored").split("\n");
    if (local.some((line) => line && line !== "!! .fleet/outbox/.gitignore")) kept = true;
    else git(p.root, "worktree", "remove", job.cwd);
  }
  await store.update((s) => {
    s.jobs[job.id]!.end = Date.now();
    event(s, result);
  });
  return result + (kept ? " Kept uncommitted work in " + job.cwd : "");
}

export async function up(p: Project, path: string) {
  const branch = feature(p.root),
    spec = /^specs\/([a-z0-9][a-z0-9_-]*)\/?$/.exec(path)?.[1];
  if (!spec || !existsSync(join(p.root, path, "spec.md"))) throw Error("Specify an existing spec folder.");
  const store = new Store(p.fleet);
  await store.update((s) => {
    if ((s.spec && s.spec !== spec) || (s.branch && s.branch !== branch)) {
      if (Object.values(s.jobs).some((j) => !j.end) || s.questions.some((q) => !q.answer))
        throw Error("Finish the current feature first.");
      delete s.jobs.feature;
    }
    s.spec = spec;
    s.branch = branch;
  });
  await launch(p, "watchdog", "watchdog", p.root, "system", "");
  await launch(
    p,
    "lead",
    "lead",
    p.root,
    "system",
    "Coordinate the approved spec " +
      path +
      " on " +
      branch +
      ". Follow the lead loop in " +
      resolve(import.meta.dir, "../.agents/skills/fleet/SKILL.md") +
      ". Never push.",
  );
}
