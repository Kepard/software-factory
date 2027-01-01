import { expect, test } from "bun:test";
import { adapter, buildTemplates, instructions, isRole, parseConfig, renderTemplate, roles, templateName } from "./config";

const sample = {
  machines: ["kepard-agents", "kepard-pc"],
  roles: { lead: "a", builder: "b", reviewer: "b", critic: "a" },
  agents: {
    a: { start: "a run", readOnly: "a read" },
    b: { start: "b run", readOnly: "b read" },
    c: { executable: "c-bin", start: "c run" },
  },
};

test("each role has instructions and builds valid hc templates", async () => {
  const config = parseConfig(sample);
  for (const role of roles) {
    expect(await instructions(role)).toBeTruthy();
  }
  expect(isRole("../lead")).toBe(false);
  expect(roles.map((r) => adapter(config, r).command)).toEqual(["a run", "b run", "b read", "a read"]);
  expect(templateName(config, "builder")).toBe("fleet-builder");
  expect(templateName(config, "builder", "c")).toBe("fleet-builder-c");

  const templates = await buildTemplates(config);
  expect(templates.has("fleet-lead.md")).toBe(true);
  expect(templates.has("fleet-builder.md")).toBe(true);
  expect(templates.has("fleet-builder-c.md")).toBe(true);
  expect(templates.has("fleet-reviewer.md")).toBe(true);
  expect(templates.has("fleet-reviewer-c.md")).toBe(false);

  const rendered = renderTemplate("fleet-builder", "Builder", "codex", "Do work.");
  expect(rendered).toContain("name: fleet-builder\n");
  expect(rendered).toContain("command: codex\n");
  expect(rendered).toContain("\nDo work.\n");
});

test("reject missing agents, invalid machines, and missing readOnly commands", () => {
  expect(() => parseConfig({ ...sample, agents: {} })).toThrow("lead");
  expect(() => parseConfig({ ...sample, machines: [""] })).toThrow("machines");
  const agents = { ...sample.agents, b: { start: "b run" } };
  expect(() => parseConfig({ ...sample, agents })).toThrow("reviewer");
  expect(() => adapter(parseConfig(sample), "reviewer", "c")).toThrow("read-only");
});
