import { endTerminal, launch, stop } from "./adapters";
import { blocked, rpc } from "./hc";
import { feature, verifyTree } from "./scheduler";
import { clean, event, Store, workers, type Job, type Project, type State } from "./state";
import { parseIssues } from "./tasks";
import { git, github } from "./tracker";

export const baseline = ["unit", "integration", "e2e", "regression", "types", "lint", "security", "build"];
export function commands(raw: unknown) {
  const policy = raw as { baseline: Record<string, unknown>; extra: unknown[] };
  const checks: string[][] = [];
  if (!policy?.baseline || !Array.isArray(policy.extra)) throw Error("Specify baseline and extra checks.");
  function add(value: unknown) {
    if (!Array.isArray(value) || !value.length || value.some((x) => typeof x !== "string" || !x.trim()))
      throw Error("Each check needs a command and its arguments.");
    checks.push(value);
  }
  for (const key of baseline) {
    const value = policy.baseline[key];
    if (typeof value === "string" && /^N\/A: \S/.test(value)) continue;
    add(value);
  }
  for (const extra of policy.extra) add(extra);
  if (!checks.length) throw Error("No required checks.");
  return checks;
}

function policy(root: string) {
  // Read only from the established main branch. Never execute commands from issue text.
  let raw: string;
  try {
    raw = git(root, "show", "refs/heads/main:fleet.quality.json");
  } catch {
    throw Error("Configure fleet.quality.json on main before merging.");
  }
  return { checks: commands(JSON.parse(raw)), hash: String(Bun.hash(raw)) };
}

export function revisions(p: Project, s: State, id: string) {
  const branch = feature(p.root),
    combined = id === "feature",
    cwd = combined ? p.root : s.jobs[id]?.cwd;
  if (!cwd || !s.spec || s.branch !== branch || (!combined && s.jobs[id]?.target !== branch))
    throw Error("No active task or feature on this branch.");
  if (!combined) verifyTree(p, id, cwd);
  const target = combined ? "main" : branch;
  for (const dir of new Set([p.root, cwd]))
    if (git(dir, "status", "--porcelain")) throw Error("Commit or set aside local changes first.");
  const head = git(cwd, "rev-parse", "HEAD"),
    base = git(p.root, "rev-parse", "refs/heads/" + target);
  if (
    head === base ||
    git(p.root, "merge-base", base, head) !== base ||
    !git(p.root, "diff", "--name-only", base, head)
  )
    throw Error("Include the latest target and add a change before review.");
  return { cwd, head, base, target, source: combined ? branch : id };
}

async function scope(p: Project, s: State, id: string) {
  const api = github(p.root),
    { tasks, byId } = parseIssues(await api.issues());
  if (id === "feature") {
    const selected = tasks.filter((t) => t.spec === s.spec);
    if (
      !selected.length ||
      selected.some((t) => !t.closed || t.canceled) ||
      Object.values(s.jobs).some((j) => j.id !== "feature" && !j.end)
    )
      throw Error("Complete all tasks before the combined review.");
    return { issue: api.repo + "/" + s.spec };
  }
  const task = byId.get(id),
    issue = api.repo + "#" + task?.number;
  if (
    !task ||
    task.spec !== s.spec ||
    task.held ||
    task.closed ||
    issue !== s.jobs[id]?.issue ||
    task.after?.some((k) => !byId.get(k)?.closed || byId.get(k)?.canceled)
  )
    throw Error("Task scope or dependencies changed.");
  return { issue, task };
}

export async function review(p: Project, id: string, override?: string) {
  const store = new Store(p.fleet),
    { state } = await store.read();
  const { issue, task } = await scope(p, state, id);
  const { cwd, head, base, target, source } = revisions(p, state, id);
  const old = state.jobs[id];
  if (old?.reviewer && (await workers(p)).some((t) => t.address === old.reviewer)) {
    if (old.reviewHead === head && old.reviewTarget === base) return old.reviewer;
    await stopReviewer(p, old.reviewer);
  }
  const nonce = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  return launch(
    p,
    "reviewer",
    id.toLowerCase() + "-reviewer",
    cwd,
    id,
    "Independently review " +
      issue +
      " against specs/" +
      state.spec +
      "/spec.md. Target " +
      target +
      ". Run git diff " +
      target +
      "..." +
      source +
      ". Revision " +
      head +
      ". If all requirements pass, end with one line containing APPROVE, a space, then code " +
      nonce +
      ". Otherwise end with REJECT and findings. Task data: " +
      JSON.stringify(task ?? issue),
    // The issue selects the builder. The reviewer has its own read-only adapter.
    override,
    (s, address) => {
      const job = (s.jobs[id] ??= {
        id,
        issue,
        agent: "lead",
        start: Date.now(),
        cwd,
        target,
        parallel: false,
        files: [],
      });
      Object.assign(job, { reviewer: address, reviewHead: head, reviewTarget: base, nonce });
      delete job.review;
      delete job.approved;
      delete job.evidence;
    },
  );
}

async function stopReviewer(p: Project, address: string) {
  const agent = (await workers(p)).find((t) => t.address === address && t.labels.role === "reviewer");
  if (!agent || blocked(agent) || agent.status?.state === "working")
    throw Error("Wait for the current review.");
  await new Store(p.fleet).update((s) => {
    s.ignored.push(address);
  });
  await endTerminal(address);
}

export function approved(job: Job, head: string, base: string) {
  return (
    !!job.reviewer &&
    job.reviewer !== job.builder &&
    job.approved === head &&
    job.reviewHead === head &&
    job.reviewTarget === base
  );
}
export function eligible(job: Job, head: string, base: string, policy: string) {
  const e = job.evidence;
  return (
    approved(job, head, base) &&
    !!e?.passed &&
    e.checks.length > 0 &&
    e.head === head &&
    e.target === base &&
    e.policy === policy
  );
}

// A verdict can appear on screen before the terminal finishes its turn.
// Check both sides of the read so a new turn cannot reuse a partial verdict.
export async function readVerdict(fleet: string, id: string, address: string, call = rpc, sleep = Bun.sleep) {
  const target = { terminal: address };
  async function snapshot() {
    const t = await call("terminal.get", target);
    if (
      t.address !== address ||
      t.labels.fleet !== fleet ||
      t.labels.task !== id ||
      t.labels.role !== "reviewer" ||
      t.state !== "live" ||
      blocked(t) ||
      t.status?.state === "error"
    )
      throw Error("Check the reviewer with hc get " + address + ".");
    return t;
  }
  for (let i = 0; i < 30; i++) {
    const before = await snapshot();
    if (before.status?.state === "idle" || before.status?.state === "done") {
      const { text } = await call("terminal.read", { ...target, lines: 0 });
      const after = await snapshot();
      if (
        before.turn === after.turn &&
        before.status.state === after.status?.state &&
        before.status_ms === after.status_ms
      )
        return text
          .split(/\r?\n/)
          .map((x) => x.trim().replace(/^•\s+/, ""))
          .filter((x) => /^(APPROVE |REJECT\b)/.test(x))
          .at(-1);
    }
    await sleep(100);
  }
  throw Error("Wait for the reviewer.");
}

export async function check(p: Project, id: string) {
  const store = new Store(p.fleet),
    { state } = await store.read(),
    job = state.jobs[id];
  const { head, base, cwd } = revisions(p, state, id);
  if (
    !job?.reviewer ||
    !job.nonce ||
    job.reviewHead !== head ||
    job.reviewTarget !== base ||
    job.reviewer === job.builder ||
    state.queue.some((q) => q.to === job.reviewer)
  )
    throw Error("Request an independent review of the current revision.");
  // A relayed report or a file in a builder's outbox cannot grant approval.
  const verdict = await readVerdict(p.fleet, id, job.reviewer);
  const ok = verdict === "APPROVE " + job.nonce;
  await store.update((s) => {
    const current = s.jobs[id]!;
    if (current.nonce !== job.nonce) throw Error("Review changed.");
    delete current.evidence;
    delete current.approved;
    current.review = verdict ? clean(verdict, 300) : "No final verdict";
    if (ok) current.approved = head;
    event(s, id + " review " + current.review);
  });
  if (!ok) throw Error("No approval. Read the review with hc read " + job.reviewer);
  const { checks, hash } = policy(p.root),
    ran: string[] = [];
  let passed = true;
  for (const argv of checks) {
    ran.push(JSON.stringify(argv));
    console.log("Checking", ran.at(-1));
    const child = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    if ((await child.exited) !== 0) {
      passed = false;
      break;
    }
  }
  const latest = revisions(p, state, id);
  if (latest.head !== head || latest.base !== base) throw Error("Revision changed. Repeat the review.");
  await store.update((s) => {
    const current = s.jobs[id]!;
    if (current.nonce !== job.nonce) throw Error("Review changed.");
    current.evidence = {
      head,
      target: base,
      passed,
      at: Date.now(),
      policy: hash,
      checks: ran,
      remaining: checks.slice(ran.length).map((argv) => JSON.stringify(argv)),
    };
    event(s, id + (passed ? " passed checks" : " failed checks"));
  });
  if (!passed) throw Error("Required check failed.");
  return id + " passed review and required checks.";
}

export async function merge(p: Project, id: string) {
  const store = new Store(p.fleet);
  await scope(p, (await store.read()).state, id);
  const pending = (await store.read()).state.jobs[id];
  if (
    pending?.approved &&
    pending.reviewer &&
    (await readVerdict(p.fleet, id, pending.reviewer)) !== "APPROVE " + pending.nonce
  )
    throw Error("The reviewer changed the verdict. Verify approval again.");
  const { state } = await store.read(),
    job = state.jobs[id];
  const { head, base, target } = revisions(p, state, id);
  if (
    !job ||
    job.nonce !== pending?.nonce ||
    !eligible(job, head, base, policy(p.root).hash) ||
    state.questions.some((q) => !q.answer)
  )
    throw Error("Resolve questions and obtain current approval and passing checks.");
  if (id === "feature") git(p.root, "switch", "main");
  if (git(p.root, "rev-parse", "HEAD") !== base || git(p.root, "symbolic-ref", "--short", "HEAD") !== target)
    throw Error("Merge target changed.");
  git(p.root, "merge", "--ff-only", head);
  await store.update((s) => {
    s.jobs[id]!.merged = head;
    if (id === "feature") s.jobs[id]!.end = Date.now();
    event(s, "Merged " + id + " into " + target);
  });
  if (id === "feature") await stop(p, id);
  return "Merged " + id + " into " + target + ".";
}
