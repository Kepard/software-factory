import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { demo, fleetSummary, meterPercent, statusTone } from "./mods/factory-panel/model.js";

test("loading and failed reads never announce an empty queue or an inactive watchdog", () => {
  const snapshot = demo();
  expect(fleetSummary(undefined, false).questions).toBe("Loading…");
  expect(fleetSummary(undefined, true).alerts).toBe("Unavailable");
  expect(fleetSummary(snapshot, true).questions).toBe("Stale");
  expect(fleetSummary([], false).questions).toBe("None open");
  expect(fleetSummary(snapshot, false)).toMatchObject({
    questions: "1 open",
    alerts: "Watchdog on",
    jobs: "2 tasks",
  });
  expect(fleetSummary([...snapshot, ...snapshot], false).alerts).toBe("2 watchdogs on");
});

test("task, quota and resource meters stay inside their tracks", () => {
  expect([undefined, "N/A", -1, 42, "80% left", "101%"].map(meterPercent)).toEqual([0, 0, 0, 42, 80, 100]);
  expect(statusTone("Changes requested")).toBe("ansi1");
  expect(statusTone("Checks failed")).toBe("ansi1");
  expect(statusTone("Not run")).toBe("muted");
  expect(statusTone("Checks passed")).toBe("done");
  expect(statusTone("unfinished")).toBe("blocked");
  expect(statusTone("IN_PROGRESS")).toBe("working");
});

// The normal check starts with no data. Render a second time with fixtures so
// native element errors in asynchronously populated rows also fail the test.
test.skipIf(!Bun.which("herdr-app"))("Herdr renders populated Factory views offline", () => {
  const home = mkdtempSync(join(tmpdir(), "factory-view-"));
  function check(name: string, setup: string) {
    const dir = join(home, "mods", name);
    cpSync(join(import.meta.dir, "mods", name), dir, { recursive: true });
    const main = join(dir, "main.js");
    const source = readFileSync(main, "utf8").replace("export default class", "class");
    const base = name === "factory-panel" ? "FactoryPanel" : "FactoryBar";
    writeFileSync(
      main,
      source +
        `
      export default class Fixture extends ${base} {
        init(props, cx) {
          super.init(props, cx);
          ${setup}
        }
      }`,
    );
    const result = Bun.spawnSync(["herdr-app", "check", dir], {
      env: {
        ...process.env,
        HERDR_APP_HOME: home,
        XDG_DATA_HOME: home,
        WAYLAND_DISPLAY: undefined,
        DISPLAY: undefined,
      },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  }
  try {
    check("factory-bar", "this.feed = { pending: 2, incidents: 1 };");
    check(
      "factory-panel",
      `
      const key = context(false).key;
      this.live[key] = demo();
      this.live[key][0].jobs[1].checks.push({ name: "Build", passed: null });
      this.cache[key + "resources"] = { data: [["CPU", "90%"], ["RAM", "20%"], ["Disk", "47%"]] };
      this.cache[key + "usage"] = { data: [
        { title: "Sessions", rows: [["t1 · Codex", "23,000 tokens", "350 MB · 12% CPU avg"]] },
        { title: "Codex · shared quota", rows: [["5h window", "9% left", "", Date.now() + 60000]] },
        { title: "Antigravity · shared quota", rows: [
          ["Weekly", "95% left", "Gemini models", Date.now() + 345600000],
          ["Five Hour", "100% left", "Claude and GPT models"]
        ] }
      ] };
    `,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
