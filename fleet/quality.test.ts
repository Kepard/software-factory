import { expect, test } from "bun:test";
import type { rpc, Worker } from "./hc";
import { parseChecks, parseVerdict, readVerdict } from "./quality";

test("parseChecks supports simplified checks map and legacy baseline format", () => {
  expect(parseChecks({ checks: { types: ["bun", "run", "typecheck"], test: ["bun", "test"] } })).toEqual([
    { name: "types", cmd: ["bun", "run", "typecheck"] },
    { name: "test", cmd: ["bun", "test"] },
  ]);

  expect(
    parseChecks({
      baseline: { unit: ["bun", "test"], e2e: "N/A: cli only" },
      extra: [["bun", "run", "lint"]],
    }),
  ).toEqual([
    { name: "unit", cmd: ["bun", "test"] },
    { name: "extra-1", cmd: ["bun", "run", "lint"] },
  ]);

  expect(() => parseChecks({ checks: {} })).toThrow();
  expect(() => parseChecks({ checks: { test: "bun test" } })).toThrow();
});

test("parseVerdict reads the last standalone VERDICT line without UI footer scraping", () => {
  expect(parseVerdict("Looks good.\nVERDICT: APPROVE\n› Ask Codex anything")).toEqual({
    verdict: "approve",
    summary: "Approved",
  });
  expect(parseVerdict("Found a bug.\n• VERDICT: REJECT: Missing null check in sync.ts\n")).toEqual({
    verdict: "reject",
    summary: "Missing null check in sync.ts",
  });
  expect(parseVerdict("VERDICT: REJECT: Old issue\nFixed!\nVERDICT: APPROVE\n")).toEqual({
    verdict: "approve",
    summary: "Approved",
  });
  expect(parseVerdict("VERDICT: REJECT:\n")).toBeUndefined();
  expect(parseVerdict("Still thinking...")).toBeUndefined();
});

test("readVerdict checks terminal state before parsing output", async () => {
  const done: Worker = {
    address: "t2",
    name: "review",
    state: "live",
    cwd: "",
    status: { state: "done" },
    labels: { fleet: "f", task: "T001", role: "reviewer" },
  };
  const call = (async (m: string) =>
    m === "terminal.get" ? done : { text: "All tests pass.\nVERDICT: APPROVE\n" }) as typeof rpc;
  expect(await readVerdict("t2", call)).toEqual({ verdict: "approve", summary: "Approved" });

  for (const bad of [
    { ...done, status: { state: "working" } },
    { ...done, status: { state: "blocked" } },
    { ...done, records: { trust: { state: "blocked" } } },
    { ...done, status: { state: "error" } },
  ]) {
    const mock = (async () => bad) as unknown as typeof rpc;
    await expect(readVerdict("t2", mock)).rejects.toThrow();
  }
});
