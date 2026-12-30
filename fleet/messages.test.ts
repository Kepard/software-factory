import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, decide, drain, flush, message, record, spool, type Message } from "./messages";
import { empty, Store } from "./state";
import type { Worker } from "./hc";

const builder: Worker = {
  state: "live",
  address: "t2",
  name: "build",
  labels: { role: "builder", fleet: "f" },
  cwd: "",
};
const lead = { ...builder, address: "t1", labels: { role: "lead", fleet: "f" } };
const ask: Message = {
  kind: "ask",
  text: "Which setting?",
  why: "Two requirements conflict.",
  options: ["private", "public"],
  onlyUser: false,
};
test("numbered rule, user override, and no delivery while blocked", async () => {
  const s = empty();
  record(s, builder, ask, "1");
  expect(s.queue[0]?.to).toBe("lead");
  expect(() => answer(s, builder, "Q1", "2")).toThrow();
  expect(() => answer(s, lead, "Q1", "3")).toThrow();
  answer(s, lead, "Q1", "2");
  expect(s.questions[0]?.answer).toMatchObject({ text: "public", by: "rule" });
  answer(s, undefined, "Q1", "1");
  expect(s.questions[0]?.answer).toMatchObject({ text: "private", by: "user" });
  await flush({ read: async () => ({ state: s }) } as Store, [{ ...builder, status: { state: "blocked" } }]);
  expect(s.queue.map((q) => q.to)).toEqual(["t2"]);
});
test("only the lead can record a routine choice with a reason, subject to user override", () => {
  const s = empty();
  record(s, builder, { ...ask, text: "Which label?", options: ["Open", "View"] }, "1");
  for (const actor of [undefined, builder])
    expect(() => decide(s, actor, "Q1", "1", "Shorter label")).toThrow();
  for (const option of ["3", "0", "custom"])
    expect(() => decide(s, lead, "Q1", option, "Shorter label")).toThrow();
  expect(() => decide(s, lead, "Q1", "1", " ")).toThrow();
  decide(s, lead, "Q1", "1", "Matches the toolbar");
  expect(s.questions[0]?.answer).toMatchObject({ by: "rule", text: "Open", reason: "Matches the toolbar" });
  expect(s.events.at(-1)?.text).toContain("Matches the toolbar");
  expect(() => decide(s, lead, "Q1", "2", "Replace")).toThrow();
  answer(s, undefined, "Q1", "2");
  expect(() => decide(s, lead, "Q1", "1", "Replace")).toThrow();
  expect(s.questions[0]?.answer).toMatchObject({ by: "user", text: "View" });
  expect(s.queue.map((q) => q.id)).toEqual(["answer:Q1"]);
});
test("decisions precede unsent reports without overtaking a launch or an uncertain delivery", () => {
  const s = empty();
  s.queue.push({ id: "start:t1", to: "t1", text: "Start" });
  for (let i = 0; i < 16; i++) record(s, builder, { kind: "report", text: "Done" }, String(i));
  s.queue.push({ id: "alert:t5:idle", to: "lead", text: "Idle" });
  record(s, builder, ask, "ask");
  expect(s.queue.slice(0, 3).map((q) => q.id)).toEqual(["start:t1", "ask:Q1", "report:0"]);
  s.queue[2]!.uncertain = true;
  s.queue[3]!.claimed = Date.now();
  record(s, lead, ask, "reserved");
  expect(() => decide(s, lead, "Q2", "1", "Self approval")).toThrow();
  answer(s, undefined, "Q2", "1");
  expect(s.queue.slice(2, 6).map((q) => q.id)).toEqual(["report:0", "report:1", "answer:Q2", "report:2"]);
  expect(s.queue).toHaveLength(20);
});
test("conflicting product requirements and new spending stay with the user", () => {
  const s = empty();
  for (const [i, text] of ["Resolve the conflicting spec?", "Pay for a new service?"].entries()) {
    const id = record(s, builder, { ...ask, text, onlyUser: true }, String(i));
    expect(() => answer(s, lead, id, "1")).toThrow();
    expect(() => decide(s, lead, id, "1", "Routine")).toThrow();
    expect(s.queue).toHaveLength(i);
    answer(s, undefined, id, "No");
  }
  expect(() => message({ ...ask, options: ["one"] })).toThrow();
  expect(() => message({ kind: "answer", text: "OK" } as unknown as Message)).toThrow();
});
test("only process outbox files from the agent's own directory, once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "outbox-"));
  try {
    const s = empty(),
      store = new Store("f");
    store.update = async (fn) => fn(s);
    spool(dir, builder.address, { kind: "pulse", progress: 25, step: "run", text: "ok\u001b\u0007" });
    expect(readFileSync(join(dir, ".fleet/outbox/.gitignore"), "utf8")).toBe("*\n");
    await drain(store, [
      { ...lead, cwd: dir },
      { ...builder, cwd: tmpdir() },
    ]);
    expect(s.processed).toHaveLength(0);
    await drain(store, [{ ...builder, cwd: dir }]);
    await drain(store, [{ ...builder, cwd: dir }]);
    expect(s.processed).toHaveLength(1);
    expect(s.pulses.t2?.text).toBe("ok");
  } finally {
    rmSync(dir, { recursive: true });
  }
});
