import { loadConfig } from "./adapters";
import { blocked, type Worker } from "./hc";
import { drain, enqueue, flush } from "./messages";
import { ready } from "./scheduler";
import { event, Store, workers, type Project, type State } from "./state";
import { parseIssues, type Task } from "./tasks";
import { github } from "./tracker";

export function status(t: Worker, s: State, list: Worker[], now: number, minutes = 15) {
  const id = t.address,
    job = s.jobs[t.labels.task ?? ""];
  if (s.ignored.includes(id) || job?.end) return "ended";
  if (t.state !== "live")
    return t.exit_code === 0 && (!t.reason || t.reason === "exited") ? "unfinished" : "crashed";
  if (blocked(t)) return "blocked";
  const state = t.status?.state ?? "unknown";
  if (state === "error") return state;
  if (s.questions.some((q) => q.address === id && !q.answer) || s.queue.some((q) => q.to === id))
    return "waiting";
  const last = Math.max(t.status_ms ?? t.created_ms ?? now, s.pulses[id]?.at ?? 0);
  if (
    state === "working" &&
    now - last >= minutes * 60000 &&
    !list.some((x) => x.parent === id && x.state === "live" && x.status?.state === "working" && !blocked(x))
  )
    return "stalled";
  if ((state === "idle" || state === "done") && now - last >= 60000 && (s.reactions[id] ?? -1) < last)
    return "unattended";
  return state;
}

export function observe(s: State, list: Worker[], tasks: Task[], now = Date.now(), minutes = 15) {
  const alerts: string[] = [];
  function notice(key: string, text: string) {
    alerts.push(key);
    if (s.alerts.includes(key)) return;
    event(s, text);
    enqueue(s, "lead", "Fleet watchdog: " + text, "alert:" + key);
  }
  for (const t of list) {
    if (["watchdog", "lead"].includes(t.labels.role!)) continue;
    const state = status(t, s, list, now, minutes);
    if (["blocked", "crashed", "stalled", "error", "unfinished", "unattended"].includes(state))
      notice(
        t.address + ":" + state,
        (t.name ?? t.address) + " " + state + (state === "blocked" ? " · hc attach " + t.address : ""),
      );
  }
  for (const t of ready(tasks, s)) notice("ready:" + t.id, t.id + " ready. Check available resources.");
  for (const key of s.alerts) {
    if (alerts.includes(key) || !/:(blocked|stalled|error)$/.test(key)) continue;
    const agent = list.find((t) => t.address === key.split(":")[0]);
    if (agent?.state === "live" && !s.ignored.includes(agent.address))
      event(s, "Cleared " + key + " · " + (agent.name ?? agent.address));
  }
  s.alerts = alerts;
  s.queue = s.queue.filter((q) => !q.id.startsWith("alert:") || alerts.includes(q.id.slice(6)));
}

export async function watchdog(p: Project) {
  const store = new Store(p.fleet),
    api = github(p.root),
    { stalledMinutes } = await loadConfig();
  let next = 0,
    tasks: Task[] = [],
    sending = false;
  for (;;) {
    try {
      const list = await workers(p, true);
      await drain(
        store,
        list.filter((t) => t.state === "live"),
      );
      if (Date.now() >= next) {
        next = Date.now() + 30000;
        void api
          .issues()
          .then((data) => {
            tasks = parseIssues(data).tasks;
          })
          .catch((e) => console.error(e.message));
      }
      await store.update((s) => observe(s, list, tasks, Date.now(), stalledMinutes));
      if (!sending) {
        sending = true;
        void flush(store, list)
          .catch((e) => console.error(e.message))
          .finally(() => {
            sending = false;
          });
      }
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
    }
    await Bun.sleep(400);
  }
}
