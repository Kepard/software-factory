import { expect, test, spyOn } from "bun:test";
import { command, instructions, isRole, parseConfig, roles, terminalName } from "./config";
import { deliver, HcError, rpc, type Terminal } from "./hc";

const sample = {
  roles: { lead: "a", builder: "b", reviewer: "b", critic: "a" },
  agents: {
    a: { start: "a run", readOnly: "a read" },
    b: { start: "b run", readOnly: "b read" },
  },
  builders: 3, stalledMinutes: 15,
};

test("each role has short instructions and a valid, distinct terminal name", async () => {
  for (const role of roles) {
    expect(await instructions(role)).toContain(role);
    expect(terminalName(role)).toMatch(/^[a-z0-9._-]{1,32}$/);
  }
  expect(new Set(roles.map(terminalName)).size).toBe(4);
  expect(isRole("../lead")).toBe(false);
});

test("sample roles select the correct commands", () => {
  const config = parseConfig(sample);
  expect(roles.map(role => command(config, role))).toEqual(["a run", "b run", "b read", "a read"]);
});

test("reject missing agents, invalid limits and writable review fallback", () => {
  expect(() => parseConfig({ ...sample, agents: {} })).toThrow("lead");
  expect(() => parseConfig({ ...sample, builders: 0 })).toThrow("builders");
  expect(() => parseConfig({ ...sample, stalledMinutes: -1 })).toThrow("stalledMinutes");
  const agents = { ...sample.agents, b: { start: "b run" } };
  expect(() => parseConfig({ ...sample, agents })).toThrow("reviewer");
});

const idle = { state: "live", status: { state: "idle" }, turn: 1 };
const dialog = { state: "blocked" };
const blockedRecord = { ...idle, status: null, records: { trust: dialog } };

function simulation(states: Terminal[], started = true, firstRefusal?: HcError) {
  let time = 0;
  let index = 0;
  const actions: string[] = [];
  const call = (async (method: string) => {
    if (method === "terminal.get") return states[Math.min(index++, states.length - 1)];
    if (method === "terminal.read") return { text: "ready" };
    actions.push(method + "@" + time);
    if (method === "terminal.send" && actions.length === 1 && firstRefusal) throw firstRefusal;
    if (method === "terminal.send") return { turn: 1, started };
  }) as typeof rpc;
  const sleep = async (ms: number | Date) => { time += Number(ms); };
  return {
    actions,
    async run() {
      const warn = spyOn(console, "error").mockImplementation(() => {});
      try {
        await deliver("t1", "demo.critic", "hello", call, sleep, () => time);
      } finally {
        warn.mockRestore();
      }
    },
  };
}

test("no text or Enter while a question is open, including records without root status", async () => {
  for (const t of [{ ...idle, status: dialog }, blockedRecord, { ...idle, records: { q: dialog } }]) {
    const sim = simulation([t]);
    await expect(sim.run()).rejects.toThrow("five minutes");
    expect(sim.actions).toEqual([]);
  }
});

test("a dialog that opens just before delivery delays the task until it closes", async () => {
  const sim = simulation([idle, blockedRecord, blockedRecord, idle]);
  await sim.run();
  expect(sim.actions).toEqual(["terminal.send@500"]);
});

test("a statusless agent gets five quiet seconds", async () => {
  const sim = simulation([{ state: "live", status: null }]);
  await sim.run();
  expect(sim.actions).toEqual(["terminal.send@5000"]);
});

test("retry an explicit startup refusal, but do not resend after a connection loss", async () => {
  const refusal = new HcError("t1 is still starting: its output has not settled", "unavailable");
  const sim = simulation([idle, idle, blockedRecord, idle], true, refusal);
  await sim.run();
  expect(sim.actions).toEqual(["terminal.send@0", "terminal.send@1000"]);
  const lost = simulation([idle], true, new HcError("Connection lost", "unavailable"));
  await expect(lost.run()).rejects.toThrow("Connection lost");
  expect(lost.actions).toEqual(["terminal.send@0"]);
});

test("retry Enter once after three seconds only for an unchanged idle turn", async () => {
  const done = { ...idle, turn: 2 };
  const sim = simulation([idle, idle, idle, done], false);
  await sim.run();
  expect(sim.actions).toEqual(["terminal.send@0", "terminal.keys@3000"]);
  for (const next of [done, blockedRecord, { ...idle, status: dialog }, { ...idle, records: { q: dialog } }]) {
    const guarded = simulation([idle, idle, next], false);
    await guarded.run();
    expect(guarded.actions).toEqual(["terminal.send@0"]);
  }
});
