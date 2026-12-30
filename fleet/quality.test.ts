import { expect, test } from "bun:test";
import { baseline, commands, eligible, readVerdict } from "./quality";
import type { Job } from "./state";

test("baseline and additions run together, with explicit exclusions only", () => {
  const policy = {
    baseline: Object.fromEntries(baseline.map((k) => [k, ["run", k]])),
    extra: [["run", "project"]],
  };
  expect(commands(policy)).toHaveLength(9);
  expect(() => commands({ ...policy, baseline: {} })).toThrow();
  expect(() => commands({ ...policy, extra: ["run shell"] })).toThrow();
  expect(commands({ ...policy, baseline: { ...policy.baseline, e2e: "N/A: library" } })).toHaveLength(8);
});
test("no merge after a missing, failed, stale, or self-approved review or check", () => {
  const job: Job = {
    id: "T001",
    issue: "a#1",
    agent: "fake",
    target: "feature",
    start: 0,
    cwd: "",
    files: [],
    parallel: false,
    builder: "t1",
    reviewer: "t2",
    approved: "tip",
    reviewHead: "tip",
    reviewTarget: "base",
    evidence: { head: "tip", target: "base", at: 0, policy: "1", checks: ["test"], passed: true },
  };
  expect(eligible(job, "tip", "base", "1")).toBe(true);
  for (const patch of [
    { reviewer: "t1" },
    { approved: undefined },
    { reviewHead: "old" },
    { evidence: undefined },
    { evidence: { ...job.evidence!, passed: false } },
    { evidence: { ...job.evidence!, checks: [] } },
  ])
    expect(eligible({ ...job, ...patch }, "tip", "base", "1")).toBe(false);
  expect(eligible(job, "new", "base", "1")).toBe(false);
  expect(eligible(job, "tip", "new", "1")).toBe(false);
  expect(eligible(job, "tip", "base", "2")).toBe(false);
});

import type { rpc, Worker } from "./hc";

test("read only a completed reviewer turn, including a change during the read", async () => {
  const terminal: Worker = {
    address: "t2",
    name: "review",
    state: "live",
    cwd: "",
    turn: 1,
    status: { state: "done" },
    labels: { fleet: "f", task: "T001", role: "reviewer" },
  };
  const working = { ...terminal, status: { state: "working" } };
  const next = { ...terminal, turn: 2 };
  const snapshots = [working, terminal, working, next, next];
  let reads = 0;
  const call = (async (m: string) =>
    m === "terminal.get"
      ? snapshots.shift()
      : { text: ++reads === 1 ? "APPROVE wrong" : "REJECT missing test" }) as typeof rpc;
  expect(await readVerdict("f", "T001", "t2", call, async () => {})).toBe("REJECT missing test");
  expect(reads).toBe(2);
  for (const t of [
    working,
    { ...terminal, status: null },
    { ...terminal, records: { trust: { state: "blocked" } } },
    { ...terminal, labels: { ...terminal.labels, role: "builder" } },
  ]) {
    const busy = (async (m: string) => {
      expect(m).toBe("terminal.get");
      return t;
    }) as typeof rpc;
    await expect(readVerdict("f", "T001", "t2", busy, async () => {})).rejects.toThrow();
  }
});
