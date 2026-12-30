import { expect, test } from "bun:test";
import { adapter, loadConfig } from "./adapters";
import { parseIssues, taskBody } from "./tasks";

test("override harness without weakening read-only roles", async () => {
  const c = await loadConfig();
  expect(adapter(c, "reviewer", "codex").line).toContain("read-only");
  expect(adapter(c, "builder", "antigravity").line).toContain("--sandbox");
  expect(() => adapter(c, "critic", "antigravity")).toThrow("read-only");
  expect(() => adapter(c, "builder", "constructor")).toThrow("Unknown");
  c.agents.fake = { start: "test", readOnly: "test read" };
  expect(adapter(c, "reviewer", "fake").line).toBe("test read");
});

test("an issue can select a configured harness", () => {
  const body = taskBody({
    spec: "one",
    id: "T001",
    title: "test",
    files: ["one"],
    do: "test",
    check: "test",
    agent: "codex",
  });
  expect(
    parseIssues([
      { body, number: 1, title: "test", labels: [{ name: "fleet" }], assignees: [], state: "open" },
    ]).tasks[0]?.agent,
  ).toBe("codex");
});
