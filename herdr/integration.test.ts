import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { empty, type Job } from "../fleet/state";
import { taskBody } from "../fleet/tasks";
import { applyChoice, present } from "./factory/live";
import { ciRows, issueRows, schedules, sessionRows } from "./factory/bridge";
import { quotaRows } from "./factory/adapters";
import {
  demo,
  demoText,
  keyAction,
  questionStatus,
  questions,
  retainGroups,
  selection,
  overflowMotion,
  refreshIntervals,
  quotaLabel,
  sessionStats,
} from "./mods/factory-panel/model.js";

test("hover moves only clipped text, stops at the last glyph and resets on exit", () => {
  expect(overflowMotion(200, 201, 1, true).left).toBe(0);
  expect(overflowMotion(200, 200, 1, true).left).toBe(0);
  expect(overflowMotion(200, 0, 1, true).left).toBe(0);
  expect(overflowMotion(undefined, 100, 1, true).left).toBe(0);
  expect(overflowMotion(200, 100, 1, true).left).toBe(-100);
  expect(overflowMotion(400, 200, 2, true)).toEqual(overflowMotion(200, 100, 1, true));
  expect(overflowMotion(200, 100, 1, false).left).toBe(0);
  expect(overflowMotion(400, 100, 1, true).duration).toBeGreaterThan(
    overflowMotion(200, 100, 1, true).duration,
  );
});

test("all panel sources load by default and compact usage preserves model and quota windows", () => {
  expect(Object.keys(refreshIntervals).sort()).toEqual([
    "commits",
    "cron",
    "github",
    "quality",
    "resources",
    "usage",
  ]);
  expect(quotaLabel("Antigravity", "Five Hour", "Gemini Models")).toBe("Antigravity · Gemini · 5h");
  expect(quotaLabel("Antigravity", "Weekly", "Claude and GPT models")).toBe(
    "Antigravity · Claude + GPT · 7d",
  );
  expect(quotaLabel("Codex", "7d window")).toBe("Codex · 7d");
  expect(sessionStats("1,500,000 tokens", "312 MB  ·  7.5% CPU avg · local tree")).toEqual([
    "1.5M tok",
    "312 MB  7.5% CPU",
  ]);
  expect(sessionStats("Tokens unavailable", "Process usage unavailable")[0]).toBe("No token data");
});

test("the project and clone stay attached to matching question and issue numbers", () => {
  const [a] = demo(),
    b = { ...a, fleet: "other", repo: "demo/tools" };
  const rows = questions([a, b]);
  expect(rows[0].key).not.toEqual(rows[1].key);
  expect(selection(rows, rows[0].key, 1).repo).toBe("demo/tools");
  const issue = {
    number: 12,
    title: "T001 Test",
    assignees: [],
    labels: [{ name: "fleet" }],
    state: "open",
    body: taskBody({ spec: "one", id: "T001", title: "Test", files: ["one"], do: "Test", check: "Test" }),
  };
  for (const name of ["demo/shop", "demo/tools"])
    expect(issueRows(name, [issue])[0]?.[2]).toContain(name + "#12");
});

test("questions use keyboard selection, reserved answers and stale-answer guards", () => {
  const rows = questions(demo());
  const q = rows[0];
  expect(["tab", "shift-tab", "1", "3", "enter", "t", "q"].map((k) => keyAction(k, q))).toEqual([
    "next",
    "previous",
    "1",
    undefined,
    "focus",
    "type",
    "close",
  ]);
  expect(questionStatus(q)).toBe("Asks you");
  expect(questionStatus({ ...q, onlyUser: false })).toBe("Asks the lead");
  expect(questionStatus(rows[1])).toBe("By the lead");
  expect(keyAction("1", rows[1])).toBeUndefined();
  const s = empty();
  s.questions.push({ ...q, at: 1 });
  const c = { ...q, at: 1, value: "2" };
  applyChoice(s, c);
  expect(s.questions[0]?.answer?.by).toBe("user");
  expect(s.queue[0]?.to).toBe(q.address);
  expect(() => applyChoice(s, c)).toThrow("changed");
  expect(demoText()).toContain("Checkout regression · Failed");
});

test("quality distinguishes a failure, skipped checks, stale evidence and completed work", () => {
  const s = empty(),
    j: Job = {
      id: "T001",
      issue: "repo/app#12",
      start: 1,
      target: "work",
      cwd: "",
      files: [],
      parallel: true,
      agent: "codex",
      builder: "t1",
      reviewer: "t2",
      approved: "tip",
      reviewTarget: "base",
      reviewHead: "tip",
      review: "APPROVE token",
      evidence: {
        head: "tip",
        target: "base",
        policy: "1",
        at: 1,
        passed: false,
        checks: ["unit", "integration"],
        remaining: ["build"],
      },
    };
  s.jobs.T001 = j;
  s.pulses.t1 = { text: "\x1bTest\r\n\u202e", step: "verify", progress: 60, at: 20 };
  s.events.push({ at: 1, text: "Restart requested for t1" }, { at: 2, text: "Restarted t1" });
  const data = present(s, [], 100);
  expect(data.jobs[0]?.pulse?.text).toBe("Test");
  expect(data.jobs[0]?.status).toBe("Checks failed");
  expect(data.jobs[0]?.checks.map((c) => c.passed)).toEqual([true, false, null]);
  expect(data.history).toHaveLength(2);
  expect(present(s, [], 100, new Set(["T001"])).jobs[0]?.status).toBe("Review outdated");
  j.merged = "tip";
  j.end = 80;
  expect(present(s, [], 100).jobs[0]?.status).toBe("Finished");
});

test("empty workflows have no scheduled runs and failed reads retain earlier rows", () => {
  expect(schedules("name: Tests\non: push", "one")).toHaveLength(0);
  const old = [{ title: "project · CI", rows: [["unit", "success"]] }];
  expect(retainGroups([{ title: old[0]!.title, error: true, rows: [] }], old)[0]).toEqual({
    ...old[0],
    error: true,
  });
  expect(retainGroups([{ title: "another · CI", error: true, rows: [] }], old)[0].rows).toHaveLength(0);
});

test("PR checks retain repository identity and distinguish empty, pending and failed checks", () => {
  expect(ciRows("demo/shop", [])).toEqual([]);
  const rows = ciRows("demo/shop", [
    {
      number: 12,
      reviewDecision: "CHANGES_REQUESTED",
      statusCheckRollup: [
        { context: "build", state: "PENDING" },
        { name: "test", conclusion: "FAILURE" },
      ],
    },
  ]);
  expect(rows).toEqual([
    ["demo/shop#12", "CHANGES_REQUESTED"],
    ["build", "PENDING", "demo/shop#12"],
    ["test", "FAILURE", "demo/shop#12"],
  ]);
});

test("session resources and quota windows remain scoped to their harness", () => {
  const rows = sessionRows(
    [
      { id: "a", pid: 101, app: "codex", cwd: "", state: "live" },
      { id: "b", pid: 201, app: "agy", cwd: "", state: "live" },
      { id: "c", app: "custom", cwd: "", state: "live" },
    ],
    "101 1 1024 1.0 fixture\n102 101 2048 2.0 fixture\n201 1 8192 0.3 fixture",
  );
  expect(rows[0]?.[2]).toContain("3 MB");
  expect(rows[1]?.[0]).toContain("Antigravity");
  expect(rows[1]?.[2]).toContain("8 MB");
  expect(rows[2]?.[2]).toContain("unavailable");
  expect(rows.every((r) => r[1] === "Tokens unavailable")).toBe(true);
  expect(quotaRows({ primary: { used_percent: 30, window_minutes: 10080 }, secondary: null })[0]?.[0]).toBe(
    "7d window",
  );
});

test("a fresh profile restores the layout and runs the standalone helper", () => {
  const dir = mkdtempSync(join(tmpdir(), "factory-profile-"));
  try {
    const env = { ...process.env, HERDR_APP_HOME: dir };
    const install = () =>
      Bun.spawnSync([process.execPath, join(import.meta.dir, "install.ts"), "--profile"], { env });
    expect(install().exitCode).toBe(0);
    expect(install().stdout.toString()).toContain("Installed 0 changed files");
    const layout = readFileSync(join(dir, "layouts/custom.json"), "utf8");
    const work = JSON.parse(layout).children.find((node: any) => node.id === "work");
    const body = work.children.find((node: any) => node.id === "work-body");
    const split = body.children.find((node: any) => node.id === "factory-split");
    expect(body.resizable).toBe(false);
    expect(split).toMatchObject({ type: "row", resizable: true, divider: { hover: "accent" } });
    expect(split.children.map((node: any) => node.id)).toEqual(["sheet", "factory-dock"]);
    expect(split.children[1]).toMatchObject({
      content: { mod: "factory-panel" }, size: { px: 366 }, min: 300, max: 600,
    });
    expect(layout).not.toMatch(/agent-diagram|side-chat/);
    const cmd = Bun.spawnSync(
      [
        process.execPath,
        join(dir, "factory/bridge.ts"),
        "collect",
        JSON.stringify({ section: "commits", roots: [import.meta.dir] }),
      ],
      { env, cwd: dir },
    );
    expect(cmd.exitCode).toBe(0);
    expect(JSON.parse(cmd.stdout.toString())[0].rows.length).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow schedules keep their own zone and display the computer's local date and time", () => {
  const script = `
    import { schedules } from "./factory/bridge";
    import { localStamp } from "./mods/factory-panel/countdown.js";
    const source = "on: { schedule: [{ cron: '0 2 * * *' }, { cron: '0 2 * * *', timezone: 'Asia/Tokyo' }] }";
    const rows = ["2026-01-15T00:00:00Z", "2026-07-15T00:00:00Z"].flatMap(start =>
      schedules(source, "nightly", Date.parse(start)).map(row => row[2])
    );
    console.log(JSON.stringify([...rows, localStamp("2026-12-31T23:30:00Z")]));
  `;
  const run = (tz: string) => {
    const result = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: import.meta.dir,
      env: { ...process.env, TZ: tz },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return JSON.parse(result.stdout.toString());
  };
  expect(run("Europe/Paris")).toEqual([
    "Next 01-15 03:00", "Next 01-15 18:00", "Next 07-15 04:00", "Next 07-15 19:00", "01-01 00:30",
  ]);
  expect(run("America/New_York")).toEqual([
    "Next 01-14 21:00", "Next 01-15 12:00", "Next 07-14 22:00", "Next 07-15 13:00", "12-31 18:30",
  ]);
});
