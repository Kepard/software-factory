import { expect, test } from "bun:test";
import { adapter, cli, launchPrompt, loadConfig } from "./adapters";
import { parseIssues, taskBody } from "./tasks";

test("read-only agents report in the terminal without a factory write request", async () => {
  for (const role of ["critic", "reviewer", "builder", "lead"] as const) {
    const text = await launchPrompt(role, "Check the form.");
    expect(text.endsWith("Check the form.")).toBe(true);
    if (role === "critic" || role === "reviewer") {
      expect(text).toContain("read-only sandbox");
      expect(text).not.toContain(cli);
      expect(text).not.toContain("pulse");
    } else {
      expect(text).toContain(cli);
      expect(text).toContain("pulse");
    }
  }
});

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
