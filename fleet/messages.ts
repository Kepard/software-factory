import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { blocked, deliver, HcError, rpc, type Worker } from "./hc";
import { authorize, clean, event, identity, Store, type Project, type State, workers } from "./state";

export type Message =
  | { kind: "pulse"; step: string; text: string; progress: number }
  | { kind: "ask"; text: string; why: string; options: string[]; onlyUser: boolean }
  | { kind: "report"; text: string };

function required(value: unknown, max = 2000) {
  if (typeof value !== "string" || !clean(value, max)) throw Error("Supply nonempty text.");
  return clean(value, max);
}

export function message(raw: Message): Message {
  const text = required(raw.text);
  switch (raw.kind) {
    case "pulse":
      if (!Number.isInteger(raw.progress) || raw.progress < 0 || raw.progress > 100)
        throw Error("Progress must be 0 to 100.");
      return { kind: "pulse", step: required(raw.step, 50), text, progress: raw.progress };
    case "ask":
      if (
        !Array.isArray(raw.options) ||
        raw.options.length < 2 ||
        raw.options.length > 4 ||
        typeof raw.onlyUser !== "boolean"
      )
        throw Error("Supply two to four options.");
      return {
        kind: "ask",
        text,
        why: required(raw.why, 500),
        options: raw.options.map((x) => required(x, 300)),
        onlyUser: raw.onlyUser,
      };
    case "report":
      return { kind: "report", text };
    default:
      throw Error("Invalid outbox message.");
  }
}

export function enqueue(s: State, to: string, text: string, id = String(crypto.randomUUID())) {
  if (s.queue.some((x) => x.id === id)) return;
  // A decision can unblock a builder. Skip unsent reports, never a launch or a delivery in doubt.
  let index = s.queue.length;
  if (id.startsWith("ask:") || id.startsWith("answer:")) {
    for (let i = s.queue.length - 1; i >= 0; i--) {
      const item = s.queue[i]!;
      if (item.claimed || item.uncertain) break;
      if (item.id.startsWith("report:")) index = i;
      else if (!item.id.startsWith("alert:")) break;
    }
  }
  s.queue.splice(index, 0, { id, to, text });
}
export function record(s: State, actor: Worker, raw: Message, id: string) {
  if (s.processed.includes(id)) return "Already recorded";
  const m = message(raw),
    at = Date.now(),
    addr = actor.address,
    from = actor.name ?? addr;
  const job = s.jobs[actor.labels.task ?? ""];
  s.processed = [...s.processed.slice(-1023), id];
  if (m.kind === "pulse") {
    s.pulses[addr] = { step: m.step, text: m.text, progress: m.progress, at };
    return "Pulse saved";
  }
  if (m.kind === "ask") {
    const key = "Q" + (s.questions.length + 1);
    const onlyUser = m.onlyUser || actor.labels.role === "lead";
    s.questions.push({
      id: key,
      from,
      address: addr,
      at,
      text: m.text,
      why: m.why,
      options: m.options,
      onlyUser,
    });
    if (!onlyUser)
      enqueue(
        s,
        "lead",
        key +
          " (routine choice for the lead) from " +
          from +
          ": " +
          m.text +
          " | " +
          m.why +
          " | " +
          m.options.map((x, i) => i + 1 + ". " + x).join(" | "),
        "ask:" + key,
      );
    event(s, from + " asked " + key);
    return key;
  }
  if (actor.labels.role === "reviewer" && job?.reviewer === addr) job.review = m.text;
  if (actor.labels.role === "builder" && job?.builder === addr) job.report = m.text;
  if (actor.labels.role !== "lead") enqueue(s, "lead", "Report from " + from + ": " + m.text, "report:" + id);
  event(s, from + " reported: " + m.text);
  return "Report saved";
}

export function decide(s: State, actor: Worker | undefined, id: string, option: string, reason: string) {
  if (actor?.labels.role !== "lead") throw Error("Run decide from the fleet lead terminal.");
  if (!/^[1-4]$/.test(option)) throw Error("Select a numbered option.");
  const why = required(reason, 500);
  answer(s, actor, id, option, why);
  event(s, id + " lead decision " + option + " · " + why);
}

export function answer(s: State, actor: Worker | undefined, id: string, value: string, reason?: string) {
  authorize(actor);
  const q = s.questions.find((x) => x.id === id);
  if (!q) throw Error("Unknown question.");
  if (actor && (q.onlyUser || q.answer)) throw Error("Only the user may answer this question.");
  const text = /^\d+$/.test(value) ? q.options[Number(value) - 1] : required(value);
  if (!text) throw Error("Select an option from the question.");
  if (q.answer?.text === text && !actor) return;
  const pending = s.queue.find((x) => x.id === "answer:" + id);
  if (pending?.claimed || pending?.uncertain)
    throw Error("Check the previous delivery before changing this answer.");
  s.queue = s.queue.filter((x) => x.id !== "answer:" + id && x.id !== "ask:" + id);
  q.answer = { text, by: actor ? "rule" : "user", at: Date.now(), ...(reason && { reason }) };
  enqueue(s, q.address, id + " answer by " + q.answer.by + ": " + text, "answer:" + id);
  event(s, id + " answered by " + q.answer.by);
}

function outbox(root: string, create = false) {
  let path = root;
  for (const part of [".fleet", "outbox"]) {
    path = join(path, part);
    if (!existsSync(path) && create) mkdirSync(path, { mode: 0o700 });
    if (!existsSync(path)) return;
    if (!lstatSync(path).isDirectory()) throw Error("Unsafe outbox path.");
  }
  return path;
}
export function spool(root: string, terminal: string, m: Message) {
  const dir = outbox(root, true)!;
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n", { flag: "wx" });
  const id = Date.now() + "-" + crypto.randomUUID();
  const file = join(dir, id);
  writeFileSync(file + ".tmp", JSON.stringify({ terminal, message: message(m) }), {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(file + ".tmp", file + ".json");
}

export async function drain(store: Store, agents: Worker[]) {
  const entries: { dir: string; file: string }[] = [];
  for (const root of new Set(agents.map((a) => a.cwd))) {
    const dir = outbox(root);
    if (dir)
      for (const file of readdirSync(dir))
        if (/^\d{13}-[a-f0-9-]{36}\.json$/.test(file)) entries.push({ dir, file });
  }
  for (const { dir, file } of entries.sort((a, b) => a.file.localeCompare(b.file))) {
    const path = join(dir, file);
    let actor: Worker | undefined, m: Message;
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.size > 65536) continue;
      const obj = JSON.parse(readFileSync(path, "utf8"));
      actor = agents.find(
        (a) =>
          a.address === obj.terminal &&
          a.labels.fleet === store.name &&
          realpathSync(join(a.cwd, ".fleet", "outbox")) === realpathSync(dir),
      );
      if (!actor || !["builder", "lead", "reviewer", "critic"].includes(actor.labels.role!)) continue;
      m = message(obj.message);
    } catch {
      continue;
    }
    await store.update((s) => record(s, actor!, m, file));
    unlinkSync(path);
  }
}

// Claim a delivery before contacting hc. Never retry after ambiguous transport failures.
export async function flush(store: Store, agents: Worker[]) {
  const { state } = await store.read();
  const busy = new Set<string>();
  for (const pending of state.queue) {
    const t = agents.find(
      (a) =>
        a.state === "live" && (pending.to === "lead" ? a.labels.role === "lead" : a.address === pending.to),
    );
    if (!t || busy.has(t.address) || blocked(t) || ["working", "error"].includes(t.status?.state ?? ""))
      continue;
    busy.add(t.address);
    const claimed = await store.update((s) => {
      const item = s.queue.find((x) => x.id === pending.id);
      if (!item || item.claimed || item.uncertain || item.text !== pending.text) return false;
      item.claimed = Date.now();
      return true;
    });
    if (!claimed) continue;
    try {
      await deliver(t.address, t.name ?? t.address, pending.text, rpc, Bun.sleep, Date.now, true);
    } catch (err) {
      await store.update((s) => {
        const item = s.queue.find((x) => x.id === pending.id);
        if (!item) return;
        delete item.claimed;
        if (!(err instanceof HcError && err.kind === "pending")) {
          item.uncertain = true;
          event(s, "Check delivery to " + t.address + " with hc read before retrying.");
        }
      });
      continue;
    }
    await store.update((s) => {
      s.queue = s.queue.filter((x) => x.id !== pending.id);
    });
  }
}

export async function post(p: Project, raw: Message) {
  const m = message(raw),
    id = String(crypto.randomUUID()),
    store = new Store(p.fleet);
  let result;
  try {
    const actor = await identity(p);
    if (!actor) throw Error("Run this command inside a fleet agent.");
    result = await store.update((s) => record(s, actor, m, id));
  } catch (e) {
    if (!(e instanceof HcError && e.kind === "connection" && process.env.HC_TERMINAL_ID)) throw e;
    spool(p.root, process.env.HC_TERMINAL_ID, m);
    return "Queued in the worktree outbox";
  }
  if (m.kind !== "pulse") await flush(store, await workers(p));
  return result;
}
