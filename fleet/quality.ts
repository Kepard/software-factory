import { adapter, loadConfig, templateName } from "./config";
import { isBlocked, launchTemplate, rpc, sendText, stopTerminal } from "./hc";
import { collect, feature } from "./scheduler";
import { clean, event, nameOf, Store, workers, type CheckResult, type Project, type State } from "./state";
import { parseIssues } from "./tasks";
import { git, github } from "./tracker";

export type CheckSpec = { name: string; cmd: string[] };

export function parseChecks(raw: unknown): CheckSpec[] {
  const obj = raw as {
    checks?: Record<string, unknown>;
    baseline?: Record<string, unknown>;
    extra?: unknown[];
  };
  const list: CheckSpec[] = [];
  const add = (name: string, cmd: unknown) => {
    if (!Array.isArray(cmd) || !cmd.length || cmd.some((x) => typeof x !== "string" || !x.trim())) {
      throw Error(`Check "${name}" needs a non-empty command array.`);
    }
    list.push({ name, cmd });
  };

  if (obj?.checks && typeof obj.checks === "object") {
    for (const [name, cmd] of Object.entries(obj.checks)) add(name, cmd);
  } else if (obj?.baseline && typeof obj.baseline === "object") {
    for (const [name, value] of Object.entries(obj.baseline)) {
      if (typeof value === "string" && /^N\/A:\s*\S/.test(value)) continue;
      add(name, value);
    }
    for (const [i, cmd] of (obj.extra ?? []).entries()) add("extra-" + (i + 1), cmd);
  } else {
    throw Error('Configure fleet.quality.json with a "checks" map.');
  }

  if (!list.length) throw Error("No checks configured in fleet.quality.json.");
  return list;
}

export function policyFor(root: string): CheckSpec[] {
  let raw: string;
  try {
    raw = git(root, "show", "refs/heads/main:fleet.quality.json");
  } catch {
    throw Error("Add fleet.quality.json to main before running checks.");
  }
  return parseChecks(JSON.parse(raw));
}

export function parseVerdict(text: string): { verdict: "approve" | "reject"; summary: string } | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim().replace(/^•\s+/, "");
    const match = /^VERDICT:\s*(APPROVE|REJECT)(?::\s*(.*))?$/i.exec(line);
    if (!match) continue;
    const verdict = match[1]!.toLowerCase() as "approve" | "reject";
    const summary = clean(match[2] ?? (verdict === "approve" ? "Approved" : ""), 300);
    if (verdict === "reject" && !summary) return undefined;
    return { verdict, summary };
  }
  return undefined;
}

export async function readVerdict(address: string, call = rpc) {
  const info = await call("terminal.get", { terminal: address });
  if (isBlocked(info)) throw Error("Reviewer is blocked. Attach with hc attach " + address);
  if (info.state === "live" && info.status?.state === "working") {
    throw Error("Reviewer is still working.");
  }
  if (info.status?.state === "error") throw Error("Reviewer reported an error. Check hc read " + address);
  const { text } = await call("terminal.read", { terminal: address, lines: 200 });
  const parsed = parseVerdict(text);
  if (!parsed) throw Error("No VERDICT line found yet. Inspect with hc read " + address);
  return parsed;
}

export function revisions(p: Project, s: State, id: string) {
  const branch = feature(p.root);
  const combined = id === "feature";
  const cwd = combined ? p.root : s.jobs[id]?.cwd;
  if (!cwd || !s.spec || s.branch !== branch) {
    throw Error("No active task or feature on this branch.");
  }
  const target = combined ? "main" : branch;
  for (const dir of new Set([p.root, cwd])) {
    if (git(dir, "status", "--porcelain")) throw Error("Commit or clean local changes first.");
  }
  const head = git(cwd, "rev-parse", "HEAD");
  const base = git(p.root, "rev-parse", "refs/heads/" + target);
  if (
    head === base ||
    git(p.root, "merge-base", base, head) !== base ||
    !git(p.root, "diff", "--name-only", base, head)
  ) {
    throw Error("Include the latest " + target + " and add a commit before review.");
  }
  return { cwd, head, base, target };
}

export async function startReview(p: Project, id: string, override?: string) {
  const store = new Store(p.fleet);
  const { state } = await store.read();
  const existing = state.jobs[id];
  if (existing?.parked) throw Error(id + " is parked: " + existing.parked);

  if (id !== "feature" && existing?.remoteCwd) {
    await collect(p, id);
  }

  const latest = (await store.read()).state;
  const { cwd, head, base, target } = revisions(p, latest, id);
  const api = github(p.root);
  const { tasks, byId } = parseIssues(await api.issues());

  if (id === "feature") {
    const specTasks = tasks.filter((t) => t.spec === latest.spec);
    if (!specTasks.length || specTasks.some((t) => !t.closed || t.canceled)) {
      throw Error("Finish all tasks before the combined feature review.");
    }
  }

  const task = id === "feature" ? undefined : byId.get(id);
  const issue = id === "feature" ? api.repo + "/" + latest.spec : existing!.issue;
  const prev = existing?.review;
  const list = await workers(p);
  const liveReviewer =
    id !== "feature" && existing?.reviewer
      ? list.find((t) => t.address === existing.reviewer && t.state === "live")
      : undefined;

  const diffHint =
    liveReviewer && prev && prev.target === base
      ? `Check the correction with git diff ${prev.head} ${head}. Prior finding: ${prev.summary}`
      : `Check the full change with git diff ${base} ${head}.`;

  const prompt = [
    `Review ${issue} against specs/${latest.spec}/spec.md. Target ${target} at ${base}, revision ${head}.`,
    diffHint,
    task ? `Task: ${task.title}. Scope: ${task.files.join(", ")}. Do: ${task.do}` : "",
    "End your review with one line: VERDICT: APPROVE or VERDICT: REJECT: <short finding>",
  ]
    .filter(Boolean)
    .join("\n");

  const config = await loadConfig();
  const { agent } = adapter(config, "reviewer", override);

  let address: string;
  if (liveReviewer) {
    await sendText(liveReviewer.address, prompt);
    address = liveReviewer.address;
  } else {
    if (existing?.reviewer) {
      await stopTerminal(existing.reviewer);
      await rpc("terminal.rm", { terminal: existing.reviewer }).catch(() => {});
    }
    address = await launchTemplate({
      name: nameOf(p, id.toLowerCase() + "-review"),
      cwd,
      template: templateName(config, "reviewer", override),
      prompt,
      labels: { fleet: p.fleet, role: "reviewer", task: id, agent },
    });
  }

  await store.update((s) => {
    const job = (s.jobs[id] ??= {
      id,
      issue,
      agent,
      machine: "local",
      cwd,
      target,
      files: [],
      parallel: false,
      start: Date.now(),
      retries: 0,
    });
    job.reviewer = address;
    delete job.review;
    delete job.checks;
    event(s, "Started review for " + id + " (" + head.slice(0, 7) + ")");
  });
  return address;
}

export async function runChecks(p: Project, id: string) {
  const store = new Store(p.fleet);
  const { state } = await store.read();
  const job = state.jobs[id];
  if (!job?.reviewer) throw Error("Start a review for " + id + " first.");
  if (job.parked) throw Error(id + " is parked: " + job.parked);

  const { cwd, head, base } = revisions(p, state, id);
  const result = await readVerdict(job.reviewer);

  if (result.verdict === "reject") {
    const parked = await store.update((s) => {
      const current = s.jobs[id]!;
      current.review = { verdict: "reject", summary: result.summary, head, target: base, at: Date.now() };
      delete current.checks;
      current.retries = (current.retries ?? 0) + 1;
      if (current.retries >= 2) {
        current.parked = "Review rejected twice: " + result.summary;
        event(s, id + " parked: " + current.parked);
      } else {
        event(s, id + " rejected: " + result.summary);
      }
      return current.parked;
    });
    throw Error("Review rejected: " + result.summary + (parked ? " (" + id + " parked)" : ""));
  }

  const specs = policyFor(p.root);
  const results: CheckResult[] = [];
  let failedName: string | undefined;
  for (const spec of specs) {
    console.log("Running check:", spec.name, spec.cmd.join(" "));
    const proc = Bun.spawnSync(spec.cmd, { cwd, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
    const passed = proc.success;
    results.push({ name: spec.name, passed });
    if (!passed) {
      failedName = spec.name;
      break;
    }
  }

  const allPassed = !failedName;
  const parked = await store.update((s) => {
    const current = s.jobs[id]!;
    current.review = { verdict: "approve", summary: result.summary, head, target: base, at: Date.now() };
    current.checks = { head, target: base, passed: allPassed, results, at: Date.now() };
    if (allPassed) {
      current.retries = 0;
      delete current.parked;
      event(s, id + " passed review and all checks (" + head.slice(0, 7) + ")");
    } else {
      current.retries = (current.retries ?? 0) + 1;
      if (current.retries >= 2) {
        current.parked = "Checks failed twice (" + failedName + ")";
        event(s, id + " parked: " + current.parked);
      } else {
        event(s, id + " failed check: " + failedName);
      }
    }
    return current.parked;
  });

  if (!allPassed) {
    throw Error("Check failed: " + failedName + (parked ? " (" + id + " parked)" : ""));
  }
  return id + " passed review and all " + results.length + " checks.";
}

export async function resumeReview(p: Project, id: string, reason: string) {
  const why = clean(reason, 200);
  if (!why) throw Error("Provide a reason with --why.");
  await new Store(p.fleet).update((s) => {
    const job = s.jobs[id];
    if (!job?.parked) throw Error(id + " is not parked.");
    delete job.parked;
    job.retries = 0;
    event(s, id + " review resumed: " + why);
  });
  return id + " hold cleared.";
}

export async function merge(p: Project, id: string) {
  const store = new Store(p.fleet);
  const { state } = await store.read();
  const job = state.jobs[id];
  if (!job || job.parked) throw Error("Cannot merge " + id + ": missing or parked.");
  const { head, base, target } = revisions(p, state, id);

  if (
    job.review?.verdict !== "approve" ||
    job.review.head !== head ||
    job.review.target !== base ||
    !job.checks?.passed ||
    job.checks.head !== head ||
    job.checks.target !== base
  ) {
    throw Error("Obtain current review approval and passing checks on " + head.slice(0, 7) + " first.");
  }

  if (id === "feature") git(p.root, "switch", "main");
  git(p.root, "merge", "--ff-only", head);

  await store.update((s) => {
    const current = s.jobs[id]!;
    current.merged = head;
    if (id === "feature") current.end = Date.now();
    event(s, "Merged " + id + " into " + target);
  });

  if (id === "feature") {
    const list = await workers(p);
    await Promise.all(list.filter((t) => t.labels.task === "feature").map((t) => stopTerminal(t.address)));
  }
  return "Merged " + id + " into " + target + ".";
}
