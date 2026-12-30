import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answer, drain, flush, message, record, spool, type Message } from "./messages";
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
test("conflicting product requirements and new spending stay with the user", () => {
  const s = empty();
  for (const [i, text] of ["Resolve the conflicting spec?", "Pay for a new service?"].entries()) {
    const id = record(s, builder, { ...ask, text, onlyUser: true }, String(i));
    expect(() => answer(s, lead, id, "1")).toThrow();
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
