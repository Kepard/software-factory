import { expect, test } from "bun:test";
import type { Config } from "./config";
import { localMachine, pickMachine } from "./sync";

const local = localMachine();
const config: Config = {
  machines: ["kepard-agents", local],
  roles: {
    coordinator: "codex",
    lead: "codex",
    builder: "codex",
    reviewer: "codex",
    critic: "codex",
    researcher: "codex",
  },
  agents: { codex: { start: "codex", readOnly: "codex" } },
};

test("pickMachine prefers configured primary, spills over when busy, and falls back when offline", async () => {
  expect(await pickMachine(config, {}, undefined, ["kepard-agents"])).toBe("kepard-agents");

  const busy = { T001: { id: "T001", machine: "kepard-agents" } };
  expect(await pickMachine(config, busy, undefined, ["kepard-agents"])).toBe(local);

  const bothBusy = {
    T001: { id: "T001", machine: "kepard-agents" },
    T002: { id: "T002", machine: local },
  };
  expect(await pickMachine(config, bothBusy, undefined, ["kepard-agents"])).toBe("kepard-agents");

  expect(await pickMachine(config, {}, undefined, [])).toBe(local);
});

test("pickMachine respects explicit --on overrides and rejects offline hosts", async () => {
  expect(await pickMachine(config, {}, "local", ["kepard-agents"])).toBe(local);
  expect(await pickMachine(config, {}, "kepard-agents", ["kepard-agents"])).toBe("kepard-agents");
  await expect(pickMachine(config, {}, "kepard-agents", [])).rejects.toThrow("not connected");
});
