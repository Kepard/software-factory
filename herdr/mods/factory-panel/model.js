export function questions(projects) {
  return projects
    .flatMap((p) =>
      p.questions.map((q) => ({
        ...q,
        key: p.fleet + "/" + q.id,
        fleet: p.fleet,
        repo: p.repo,
        root: p.root,
      })),
    )
    .sort((a, b) => Number(!!a.answer) - Number(!!b.answer) || Number(b.onlyUser) - Number(a.onlyUser));
}

export function selection(rows, key, step = 0) {
  if (!rows.length) return;
  const i = Math.max(
    0,
    rows.findIndex((q) => q.key === key),
  );
  return rows[(i + step + rows.length) % rows.length];
}

export function keyAction(key, q) {
  if (key === "escape" || key === "q") return "close";
  if (!q) return;
  if (["tab", "down", "right"].includes(key)) return "next";
  if (["shift-tab", "up", "left"].includes(key)) return "previous";
  if (key === "enter") return "focus";
  if (!q.answer && key === "t") return "type";
  if (!q.answer && /^[1-4]$/.test(key) && q.options[Number(key) - 1]) return key;
}

export function retainGroups(data, previous = []) {
  return data.map((g) =>
    g.error ? { ...g, rows: previous.find((old) => old.title === g.title)?.rows || [] } : g,
  );
}

export function questionStatus(q) {
  if (!q.answer) return q.onlyUser ? "Asks you" : "Asks the lead";
  return (q.answer.by === "rule" ? "By the lead" : "By you") + (q.queued ? " · queued" : "");
}

export function demo() {
  return [
    {
      fleet: "demo",
      repo: "demo/shop",
      watchdog: true,
      root: "",
      questions: [
        {
          id: "Q1",
          from: "T002",
          address: "t2",
          onlyUser: true,
          text: "How long should a cart be saved?",
          why: "The spec leaves the expiry open.",
          options: ["Seven days", "One day"],
        },
        {
          id: "Q2",
          from: "T003",
          address: "t3",
          text: "Which time format?",
          options: ["24-hour", "12-hour"],
          answer: { text: "24-hour", by: "rule" },
        },
      ],
      jobs: [
        {
          id: "T002",
          issue: "demo/shop#12",
          status: "Needs review",
          agent: "codex",
          address: "t2",
          checks: [],
          pulse: { progress: 60, step: "test", text: "Checking cart expiry" },
        },
        {
          id: "T003",
          issue: "demo/shop#13",
          status: "Checks failed",
          agent: "antigravity",
          address: "t3",
          verdict: "Approved",
          checks: [
            { name: "Unit tests", passed: true },
            { name: "Checkout regression", passed: false },
          ],
        },
      ],
      alerts: [{ address: "t2", name: "T002", condition: "blocked" }],
      history: [{ text: "Restarted T003", at: Date.now() }],
    },
  ];
}

export function demoText() {
  const data = demo(),
    p = data[0];
  return [
    "Factory · Demo · " + p.repo,
    ...questions(data).flatMap((q) => [
      q.id + " · " + questionStatus(q) + " · " + q.text,
      ...(q.answer
        ? [q.answer.text]
        : q.options.map((o, i) => i + 1 + ". " + o + (i ? "" : " · recommended"))),
    ]),
    ...p.jobs.flatMap((j) => [
      j.issue + " · " + j.agent + " · " + j.status,
      ...(j.pulse
        ? [j.pulse.progress + "% · " + j.pulse.text]
        : j.checks.map((c) => c.name + " · " + (c.passed ? "Passed" : "Failed"))),
    ]),
    "Watchdog · " + p.alerts[0].name + " " + p.alerts[0].condition + " · " + p.history[0].text,
  ].join("\n");
}

// Both measurements come from GPUI, so font metrics, emoji and zoom are respected.
export function overflowMotion(content, viewport, zoom, hover) {
  const distance = Math.ceil((content - viewport) / (zoom || 1));
  if (!hover || !Number.isFinite(distance) || distance < 1 || viewport <= 0)
    return { left: 0, duration: 100, delay: 0 };
  return { left: -distance, duration: Math.max(300, distance * 24), delay: 300 };
}

export const refreshIntervals = {
  resources: 4500,
  usage: 10000,
  quality: 60000,
  github: 60000,
  cron: 60000,
  commits: 10000,
};

export function sessionStats(value, note) {
  const count = /^([\d,]+) tokens$/.exec(value)?.[1];
  const amount = Number(count?.replaceAll(",", ""));
  const tokens = !count
    ? "No token data"
    : amount >= 1e6
      ? (amount / 1e6).toFixed(1) + "M tok"
      : amount >= 1e3
        ? (amount / 1e3).toFixed(1) + "k tok"
        : count + " tok";
  return [
    tokens,
    note
      ?.replace(/\s*· local tree$/, "")
      .replace(" CPU avg", " CPU")
      .replace(/\s+·\s+/, "  "),
  ];
}

export function quotaLabel(name, label, group) {
  const window = label
    .replace(/ window$/, "")
    .replace(/^Weekly$/i, "7d")
    .replace(/^Five Hour$/i, "5h");
  const models = group?.replace(/ models$/i, "").replace(/ and /g, " + ");
  return [name.replace(" · shared quota", ""), models, window].filter(Boolean).join(" · ");
}

export function meterPercent(value) {
  const number = parseFloat(value);
  return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 0;
}

export function statusTone(value) {
  if (/failure|error|changes.requested|failed|outdated|crashed|timed.out|rejected/i.test(value))
    return "ansi1";
  if (/held|blocked|stalled|needs|required|question|asks you|unfinished|unattended|unavailable/i.test(value))
    return "blocked";
  if (/success|approved|passed|finished|ready|merged|watchdog on/i.test(value)) return "done";
  if (/pending|in.progress|queued|running/i.test(value)) return "working";
  return "muted";
}

export function fleetSummary(projects, stale) {
  const jobs = projects?.reduce((sum, p) => sum + p.jobs.length, 0) || 0;
  const count = jobs ? jobs + (jobs === 1 ? " task" : " tasks") : "";
  if (stale || !projects) {
    const note = stale ? (projects ? "Stale" : "Unavailable") : "Loading…";
    const tone = stale ? "blocked" : "muted";
    return { questions: note, alerts: note, questionsTone: tone, alertsTone: tone, jobs: count };
  }
  const rows = projects.flatMap((p) => p.questions);
  const open = rows.filter((q) => !q.answer).length;
  const online = projects.filter((p) => p.watchdog).length;
  return {
    questions: open ? open + " open" : rows.length ? rows.length + " answered" : "None open",
    questionsTone: open ? "blocked" : "muted",
    alerts: online ? (online > 1 ? online + " watchdogs on" : "Watchdog on") : "Watchdog off",
    alertsTone: online ? "done" : "muted",
    jobs: count,
  };
}
