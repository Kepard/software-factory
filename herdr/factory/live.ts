import {
  Store,
  project,
  clean,
  workers,
  identity,
  type Job,
  type State,
  type Project,
} from "../../fleet/state";
import { answer, flush } from "../../fleet/messages";
import { git } from "../../fleet/tracker";
import type { Worker } from "../../fleet/hc";

// Subscribe first, then compare versions. This covers writes during reconnect and
// uses a separate connection for doc.get, as required by the hc protocol.
export async function listen(names: string[], versions: Record<string, number> = {}) {
  const docs = [...new Set(names.filter((n) => /^fleet-[a-z0-9._-]{1,26}$/.test(n)))].sort();
  if (!docs.length) throw Error("No local fleet.");
  const child = Bun.spawn(["hc", "connect"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), 45000);
  async function snapshot() {
    const states = await Promise.all(docs.map((name) => new Store(name).read()));
    return {
      versions: Object.fromEntries(docs.map((name, i) => [name, states[i]!.version])),
      pending: states.reduce(
        (sum, d) => sum + d.state.questions.filter((q) => q.onlyUser && !q.answer).length,
        0,
      ),
      incidents: states.reduce(
        (sum, d) => sum + d.state.alerts.filter((key) => /:(crashed|stalled|unfinished)$/.test(key)).length,
        0,
      ),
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
        // End a quiet request periodically so closing the mod leaves no daemon.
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

function gate(job: Job, open: boolean, stale: boolean) {
  if (job.merged) return job.end ? "Finished" : "Merged";
  if (stale) return "Review outdated";
  if (job.review?.startsWith("REJECT")) return "Changes requested";
  if (!job.approved || !job.reviewer || job.reviewer === job.builder)
    return job.reviewer ? "Review pending" : "Needs review";
  const e = job.evidence;
  if (!e?.checks.length) return "Checks required";
  if (e.head !== job.approved || e.target !== job.reviewTarget) return "Checks outdated";
  if (!e.passed) return "Checks failed";
  return open ? "Question open" : "Checks passed";
}

export function present(s: State, agents: Worker[], now = Date.now(), outdated = new Set<string>()) {
  const questions = s.questions
    .filter((q) => !q.answer || q.answer.at >= now - 86400000)
    .map((q) => ({
      ...q,
      text: clean(q.text),
      why: clean(q.why),
      options: q.options.map((x) => clean(x, 300)),
      from: clean(q.from, 64),
      queued: s.queue.some((m) => m.id === "answer:" + q.id),
    }))
    .sort(
      (a, b) =>
        Number(!!a.answer) - Number(!!b.answer) || Number(b.onlyUser) - Number(a.onlyUser) || b.at - a.at,
    );
  const jobs = Object.values(s.jobs)
    .filter((j) => !j.end || j.end >= now - 86400000)
    .map((j) => {
      const address = j.reviewer && !j.approved ? j.reviewer : j.builder;
      const pulse = (address && s.pulses[address]) || (j.builder && s.pulses[j.builder]);
      const e = j.evidence;
      return {
        id: j.id,
        issue: clean(j.issue, 140),
        address,
        agent: j.agent,
        status: gate(
          j,
          questions.some((q) => !q.answer),
          outdated.has(j.id),
        ),
        pulse:
          pulse && !j.end
            ? {
                at: pulse.at,
                step: clean(pulse.step, 50),
                progress: pulse.progress,
                text: clean(pulse.text, 300),
              }
            : undefined,
        verdict: j.review?.startsWith("APPROVE ") ? "Approved" : clean(j.review || "", 500),
        report: clean(j.report || "", 500),
        head: e?.head.slice(0, 8),
        checks: e
          ? [
              ...e.checks.map((value, i) => ({
                name: clean(value, 250),
                passed: e.passed || i + 1 < e.checks.length,
              })),
              ...(e.remaining ?? []).map((value) => ({ name: clean(value, 250), passed: null })),
            ]
          : [],
      };
    })
    .sort((a, b) => Number(a.status === "Finished") - Number(b.status === "Finished"));
  const online = agents.filter((t) => t.state === "live");
  const history = s.events
    .filter((e) =>
      /^(Cleared |Restart |Restarted |Stopping |Check delivery )| (crashed|stalled|error|unfinished|unattended|blocked)\b/.test(
        e.text,
      ),
    )
    .slice(-12)
    .reverse()
    .map((e) => ({ at: e.at, text: clean(e.text, 250) }));
  return {
    jobs,
    questions,
    history,
    watchdog: online.some((t) => t.labels.role === "watchdog"),
    alerts: s.alerts
      .filter((key) => !key.startsWith("ready:"))
      .map((key) => {
        const [address, condition] = key.split(":");
        const agent = agents.find((a) => a.address === address);
        return { address, condition, name: clean(agent?.name || address || "", 64) };
      }),
  };
}

function outdated(p: Project, s: State) {
  const ids = new Set<string>();
  for (const j of Object.values(s.jobs)) {
    if (j.end || j.merged || !j.reviewHead) continue;
    try {
      const source = j.id === "feature" ? s.branch : j.id;
      if (
        git(p.root, "rev-parse", "refs/heads/" + source) !== j.reviewHead ||
        git(p.root, "rev-parse", "refs/heads/" + j.target) !== j.reviewTarget ||
        git(j.cwd, "status", "--porcelain")
      )
        ids.add(j.id);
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
        version,
        ...present(state, agents, Date.now(), outdated(p, state)),
      };
    }),
  );
}

export type Choice = {
  root: string;
  fleet: string;
  id: string;
  address: string;
  at: number;
  previous?: number;
  value: string;
};
export function applyChoice(state: State, c: Choice) {
  const q = state.questions.find((q) => q.id === c.id);
  if (!q || q.at !== c.at || q.address !== c.address || q.answer?.at !== c.previous)
    throw Error("The question changed. Refresh first.");
  answer(state, undefined, c.id, c.value);
}
export async function reply(c: Choice) {
  const p = project(c.root);
  if (p.fleet !== c.fleet || (await identity(p)))
    throw Error("Answer from the matching local Herdr project.");
  const store = new Store(p.fleet);
  await store.update((s) => applyChoice(s, c));
  // Once stored, the watchdog owns retries even if the UI disconnects.
  try {
    await flush(
      store,
      (await workers(p)).filter((t) => t.address === c.address),
    );
  } catch {
    return { queued: true };
  }
  return { queued: (await store.read()).state.queue.some((q) => q.id === "answer:" + c.id) };
}
