import { Store, project, clean, workers, type Job, type State, type Project } from "../../fleet/state";
import { isBlocked, type Worker } from "../../fleet/hc";
import { git } from "../../fleet/tracker";

export async function listen(names: string[], versions: Record<string, number> = {}) {
  const docs = [...new Set(names.filter((n) => /^fleet-[a-z0-9._-]{1,26}$/.test(n)))].sort();
  if (!docs.length) throw Error("No local fleet.");
  const child = Bun.spawn(["hc", "connect"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), 45000);

  async function snapshot() {
    const states = await Promise.all(docs.map((name) => new Store(name).read()));
    const incidents = states.reduce((sum, d) => {
      const jobs = Object.values(d.state.jobs);
      return (
        sum +
        jobs.filter((j) => !j.end && (!!j.parked || j.checks?.passed === false || j.review?.verdict === "reject"))
          .length
      );
    }, 0);
    return {
      versions: Object.fromEntries(docs.map((name, i) => [name, states[i]!.version])),
      incidents,
    };
  }

  try {
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events.subscribe", params: { docs } }) + "\n",
    );
    await child.stdin.flush();
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const part of child.stdout) {
      buffer += decoder.decode(part, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.error) throw Error("Cannot subscribe to fleet events.");
        if (msg.id === 1 || msg.method === "event" || msg.method === "missed") {
          const snap = await snapshot();
          if (docs.some((n) => snap.versions[n] !== versions[n])) return snap;
        }
        if (msg.method === "heartbeat") return null;
      }
    }
    throw Error("Fleet connection closed.");
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill();
    await child.exited;
  }
}

function statusOf(job: Job, stale: boolean) {
  if (job.merged) return job.end ? "Finished" : "Merged";
  if (job.parked) return "Review parked";
  if (stale) return "Review outdated";
  if (job.checks?.passed) return "Checks passed";
  if (job.checks && !job.checks.passed) return "Checks failed";
  if (job.review?.verdict === "reject") return "Changes requested";
  if (job.review?.verdict === "approve") return "Approved";
  if (job.reviewer) return "In review";
  return "Building";
}

export function present(s: State, agents: Worker[], now = Date.now(), staleIds = new Set<string>()) {
  const jobs = Object.values(s.jobs)
    .filter((j) => !j.end || j.end >= now - 86400000)
    .map((j) => {
      const address = j.reviewer && j.review?.verdict !== "approve" ? j.reviewer : j.builder;
      const status = statusOf(j, staleIds.has(j.id));
      const summary = j.parked
        ? clean(j.parked, 200)
        : j.review?.verdict === "reject"
          ? clean(j.review.summary, 200)
          : "";
      return {
        id: j.id,
        issue: clean(j.issue, 120),
        title: clean(j.title ?? "", 120),
        address,
        agent: clean(j.agent, 40),
        machine: clean(j.machine || "local", 40),
        status,
        summary,
        retries: j.retries ?? 0,
        start: j.start,
        end: j.end,
        head: (j.checks?.head ?? j.review?.head)?.slice(0, 7),
        checks: (j.checks?.results ?? []).map((c) => ({ name: clean(c.name, 60), passed: c.passed })),
      };
    })
    .sort((a, b) => Number(a.status === "Finished") - Number(b.status === "Finished") || a.start - b.start);

  const attention: { label: string; detail: string; address?: string; tone: "blocked" | "error" }[] = [];
  for (const j of jobs) {
    if (j.status === "Review parked" || j.status === "Checks failed" || j.status === "Changes requested") {
      attention.push({
        label: j.id + " · " + j.status,
        detail: j.summary || j.issue,
        address: j.address,
        tone: j.status === "Review parked" ? "blocked" : "error",
      });
    }
  }
  for (const a of agents) {
    if (a.state !== "live") continue;
    if (isBlocked(a) || a.status?.state === "error") {
      attention.push({
        label: clean(a.name ?? a.address, 48) + " · " + (isBlocked(a) ? "Blocked" : "Error"),
        detail: a.address,
        address: a.address,
        tone: isBlocked(a) ? "blocked" : "error",
      });
    }
  }

  const events = s.events
    .slice(-8)
    .reverse()
    .map((e) => ({ at: e.at, text: clean(e.text, 200) }));

  return { jobs, attention, events };
}

function outdated(p: Project, s: State) {
  const ids = new Set<string>();
  for (const j of Object.values(s.jobs)) {
    if (j.end || j.merged || !j.review) continue;
    try {
      const source = j.id === "feature" ? s.branch : j.id;
      if (
        git(p.root, "rev-parse", "refs/heads/" + source) !== j.review.head ||
        git(p.root, "rev-parse", "refs/heads/" + j.target) !== j.review.target ||
        git(j.cwd, "status", "--porcelain")
      ) {
        ids.add(j.id);
      }
    } catch {
      ids.add(j.id);
    }
  }
  return ids;
}

export function projects(roots: string[]) {
  const unique = new Map<string, Project>();
  for (const cwd of roots) {
    try {
      const p = project(cwd);
      if (!unique.has(p.fleet)) unique.set(p.fleet, p);
    } catch {
      /* A Herdr space can be outside Git. */
    }
  }
  return [...unique.values()];
}

export async function live(roots: string[]) {
  return Promise.all(
    projects(roots).map(async (p) => {
      const [{ state, version }, agents] = await Promise.all([new Store(p.fleet).read(), workers(p, true)]);
      const repo = Object.values(state.jobs).at(-1)?.issue.split("#")[0] ?? p.slug;
      return {
        fleet: p.fleet,
        root: p.root,
        repo,
        branch: state.branch,
        spec: state.spec,
        version,
        ...present(state, agents, Date.now(), outdated(p, state)),
      };
    }),
  );
}
