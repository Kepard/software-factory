import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProgress, demo, duration, meterPercent, relativeTime, statusTone, taskMeta } from "./mods/factory-panel/model.js";

test("meters, tones, progress, relative time, and task meta format cleanly", () => {
  expect([undefined, "N/A", -1, 42, "80% left", "101%"].map(meterPercent)).toEqual([0, 0, 0, 42, 80, 100]);
  expect(statusTone("Changes requested")).toBe("ansi1");
  expect(statusTone("Checks failed")).toBe("ansi1");
  expect(statusTone("Review parked")).toBe("blocked");
  expect(statusTone("Checks passed")).toBe("done");
  expect(statusTone("Building")).toBe("working");
  expect(statusTone("In review")).toBe("working");
  expect(statusTone("Not run")).toBe("muted");

  expect(duration(45_000)).toBe("45s");
  expect(duration(180_000)).toBe("3m");
  expect(duration(5_400_000)).toBe("1h 30m");
  expect(relativeTime(1_000_000 - 30_000, 1_000_000)).toBe("just now");
  expect(relativeTime(1_000_000 - 180_000, 1_000_000)).toBe("3m ago");

  const projects = demo(2_000_000);
  expect(taskMeta(projects[0].jobs[1], 2_000_000)).toBe("kepard-agents · codex · 8m");
  expect(taskMeta(projects[0].jobs[2], 2_000_000)).toBe("kepard-pc · antigravity · 20m · 2 retries");
  expect(buildProgress(projects, 1)).toEqual({
    branch: "feature/cart-export",
    root: "",
    done: 1,
    active: 2,
    ready: 1,
    total: 4,
    percent: 25,
  });
});

test.skipIf(!Bun.which("herdr-app"))("Herdr renders populated Factory bar and all 3 panel tabs offline", () => {
  const home = mkdtempSync(join(tmpdir(), "factory-view-"));
  function check(name: string, setup: string) {
    const dir = join(home, "mods", name);
    rmSync(dir, { recursive: true, force: true });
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
    check("factory-bar", "this.feed = { incidents: 1 };");
    for (const tab of ["build", "quotas", "repo"]) {
      check(
        "factory-panel",
        `
        this.tab = ${JSON.stringify(tab)};
        const key = context(false).key;
        this.live[key] = demo();
        this.cache[key + "resources"] = { data: [["CPU", "90%"], ["RAM", "20%"], ["Disk", "47%"]] };
        this.cache[key + "usage"] = { data: [
          { title: "Sessions", rows: [["t1 · Codex", "23,000 tokens", "350 MB · 12% CPU avg"]] },
          { title: "Codex · shared quota", rows: [["5h window", "9% left", "", Date.now() + 60000]] },
          { title: "Antigravity · shared quota", rows: [
            ["Weekly", "95% left", "Gemini models", Date.now() + 345600000],
            ["Five Hour", "100% left", "Claude and GPT models"]
          ] }
        ] };
        this.cache[key + "github"] = { data: [
          { title: "demo/shop · Backlog", rows: [["Add export", "ready", "demo/shop#14 · T004"]] },
          { title: "demo/shop · Open PRs", rows: [["Fix login", "#22"]] },
          { title: "demo/shop · Open issues", rows: [["Dark mode", "#19"]] }
        ] };
        this.cache[key + "quality"] = { data: [
          { title: "demo/shop · CI runs", rows: [["Tests", "success", "01-01 23:00"]] }
        ] };
        this.cache[key + "commits"] = { data: [
          { title: "demo/shop · Recent commits", rows: [["Initial commit", "abc1234", "01-01 22:00"]] }
        ] };
      `,
      );
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
