import { expect, test } from "bun:test";
import type { Worker } from "./hc";
import { ready } from "./scheduler";
import { empty } from "./state";
import { observe, status } from "./watchdog";
import { record } from "./messages";

const t: Worker = {
  state: "live",
  status_ms: 1,
  address: "t1",
  name: "builder",
  labels: { role: "builder" },
  cwd: "",
};
const now = 900001;
test("status distinguishes dialog, loss, exit, error, stale activity, and intentional cleanup", () => {
  const s = empty();
  const check = (patch: Partial<Worker>) => status({ ...t, ...patch }, s, [], now);
  expect(check({ state: "finished", exit_code: 0 })).toBe("unfinished");
  for (const reason of ["killed", "holder_lost", "exited"])
    expect(check({ state: "finished", reason, exit_code: 1 })).toBe("crashed");
  expect(check({ status: { state: "blocked" } })).toBe("blocked");
  expect(check({ records: { test: { state: "blocked" } } })).toBe("blocked");
  expect(check({ status: { state: "error" } })).toBe("error");
  expect(check({ status: { state: "working" } })).toBe("stalled");
  for (const state of ["idle", "done"]) {
    expect(check({ status: { state } })).toBe("unattended");
    expect(check({ status: { state }, status_ms: now - 59999 })).toBe(state);
  }
  s.reactions.t1 = now;
  expect(check({ status: { state: "idle" } })).toBe("idle");
  s.ignored.push(t.address);
  expect(check({ state: "finished" })).toBe("ended");
});

test("watchdog alerts once per incident and excludes recent pulses, questions and busy children", () => {
  const s = empty(),
    agent = { ...t, status: { state: "working" } };
  observe(s, [agent], [], now);
  observe(s, [agent], [], now + 1);
  expect(s.events).toHaveLength(1);
  const child = { ...agent, address: "t2", parent: t.address, status_ms: now };
  expect(status(agent, s, [child], now)).toBe("working");
  s.pulses.t1 = { text: "test", step: "test", progress: 5, at: now };
  observe(s, [agent], [], now);
  expect(s.alerts).toHaveLength(0);
  observe(s, [agent], [], 2 * now);
  expect(s.events.map((e) => e.text)).toEqual([
    "builder stalled",
    "Cleared t1:stalled · builder",
    "builder stalled",
  ]);
  record(s, t, { kind: "ask", text: "?", why: "test", options: ["a", "b"], onlyUser: true }, "1");
  expect(status(agent, s, [], 2 * now)).toBe("waiting");
});

test("four independent tasks plus a fifth in another project, with overlap and dependencies held", () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    id: "T00" + (i + 1),
    spec: "test",
    title: "test",
    do: "test",
    check: "test",
    files: ["src/" + i],
    parallel: true,
    after: i === 5 ? ["T001"] : [],
  }));
  tasks[4]!.files = ["src/0/other"];
  const a = empty(),
    b = empty();
  for (const task of tasks.slice(0, 4)) {
    expect(ready(tasks, a)).toContain(task);
    a.jobs[task.id] = { ...task, issue: "a#" + task.id, start: 1, agent: "test", cwd: "", target: "test" };
  }
  expect(ready(tasks, a)).toHaveLength(0);
  expect(ready([tasks[0]!], b)).toHaveLength(1);
  // The watchdog may still have the open issue cached after finish.
  a.jobs.T001!.end = now;
  expect(ready([tasks[0]!], a)).toHaveLength(0);
  observe(a, [], [tasks[0]!], now);
  expect(a.alerts).not.toContain("ready:T001");
});
