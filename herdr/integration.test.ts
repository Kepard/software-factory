import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { empty, type Job } from "../fleet/state";
import { taskBody } from "../fleet/tasks";
import { present } from "./factory/live";
import { ciRows, issueRows, schedules, sessionRows } from "./factory/bridge";
import { quotaRows } from "./factory/adapters";
import { remoteTab } from "./mods/factory-bar/remote.js";
import { demoText, quotaLabel, refreshIntervals, retainGroups, sessionStats } from "./mods/factory-panel/model.js";

test("quota labels and session stats stay compact", () => {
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
  expect(sessionStats("1,500,000 tokens", "312 MB  ·  7.5% CPU avg · local tree")).toBe(
    "1.5M tok · 312 MB  7.5% CPU",
  );
  expect(sessionStats("Tokens unavailable", "Process usage unavailable")).toBe("N/A tok");
  expect(demoText()).toContain("✗ unit");
});

test("remoteTab adopts live remote fleet terminals without duplicating spaces", () => {
  const hosts = [{ name: "kepard-agents", layout: "ready" }];
  const spaces = [{ machine: "kepard-agents", name: "Factory · kepard-agents", id: "kepard-agents/s1" }];
  expect(
    remoteTab({ address: "kepard-agents/t3", state: "live", labels: { fleet: "fleet-app" } }, hosts, spaces),
  ).toEqual(["label", "kepard-agents/t3", "herdr.space=s1", "factory.shown=1"]);
  expect(
    remoteTab({ address: "t3", state: "live", labels: { fleet: "fleet-app" } }, hosts, spaces),
  ).toBeUndefined();
});

test("present maps job status, checks, attention items, and stale reviews", () => {
  const s = empty();
  const j: Job = {
    id: "T001",
    issue: "repo/app#12",
    title: "Add export",
    start: 1,
    target: "work",
    cwd: "",
    files: [],
    parallel: true,
    agent: "codex",
    machine: "kepard-agents",
    builder: "kepard-agents/t1",
    reviewer: "t2",
    retries: 1,
    review: { verdict: "approve", summary: "Approved", head: "tip", target: "base", at: 10 },
    checks: {
      head: "tip",
      target: "base",
      at: 20,
      passed: false,
      results: [
        { name: "types", passed: true },
        { name: "unit", passed: false },
      ],
    },
  };
  s.jobs.T001 = j;
  const data = present(s, [{ address: "t1", name: "builder", state: "live", cwd: "", status: { state: "blocked" }, labels: {} }], 100);
  expect(data.jobs[0]?.status).toBe("Checks failed");
  expect(data.jobs[0]?.checks.map((c) => c.passed)).toEqual([true, false]);
  expect(data.attention).toHaveLength(1);
  expect(present(s, [], 100).attention).toHaveLength(0);
  expect(present(s, [], 100, new Set(["T001"])).jobs[0]?.status).toBe("Review outdated");
  j.merged = "tip";
  j.end = 80;
  expect(present(s, [], 100).jobs[0]?.status).toBe("Finished");
});

test("issueRows, ciRows, schedules, and retainGroups handle edge cases cleanly", () => {
  const issue = {
    number: 12,
    title: "T001 Test",
    assignees: [],
    labels: [{ name: "fleet" }],
    state: "open",
    body: taskBody({ spec: "one", id: "T001", title: "Test", files: ["one"], do: "Test", check: "Test" }),
  };
  for (const name of ["demo/shop", "demo/tools"]) {
    expect(issueRows(name, [issue])[0]?.[2]).toContain(name + "#12");
  }
  expect(schedules("name: Tests\non: push", "one")).toHaveLength(0);
  const old = [{ title: "project · CI", rows: [["unit", "success"]] }];
  expect(retainGroups([{ title: old[0]!.title, error: true, rows: [] }], old)[0]).toEqual({
    ...old[0],
    error: true,
  });
  expect(ciRows("demo/shop", [])).toEqual([]);
  expect(
    ciRows("demo/shop", [
      {
        number: 12,
        reviewDecision: "CHANGES_REQUESTED",
        statusCheckRollup: [{ name: "test", conclusion: "FAILURE" }],
      },
    ]),
  ).toEqual([
    ["demo/shop#12", "CHANGES_REQUESTED"],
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

test("workflow schedules keep their own zone and display local date and time", () => {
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
