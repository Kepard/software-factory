export function retainGroups(data, previous = []) {
  return data.map((g) =>
    g.error ? { ...g, rows: previous.find((old) => old.title === g.title)?.rows || [] } : g,
  );
}

export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? hours + "h " + (minutes % 60) + "m"
    : Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}

export function taskMeta(job, now = Date.now()) {
  const parts = [];
  if (job.machine) parts.push(job.machine);
  if (job.agent) parts.push(job.agent);
  const elapsed = (job.end ?? now) - job.start;
  if (Number.isFinite(elapsed) && elapsed >= 0) parts.push(duration(elapsed));
  if (job.retries > 0) parts.push(job.retries + (job.retries === 1 ? " retry" : " retries"));
  return parts.join(" · ");
}

export function demo(now = Date.now()) {
  return [
    {
      fleet: "demo",
      repo: "demo/shop",
      branch: "feature/cart",
      spec: "001-cart",
      root: "",
      jobs: [
        {
          id: "T002",
          issue: "demo/shop#12",
          title: "Add cart expiry notice",
          status: "In review",
          start: now - 480000,
          retries: 0,
          machine: "kepard-agents",
          agent: "codex",
          address: "kepard-agents/t2",
          checks: [],
          summary: "",
        },
        {
          id: "T003",
          issue: "demo/shop#13",
          title: "Validate coupon codes",
          status: "Checks failed",
          start: now - 1200000,
          retries: 1,
          machine: "kepard-pc",
          agent: "antigravity",
          address: "t3",
          summary: "unit tests failed",
          checks: [
            { name: "types", passed: true },
            { name: "unit", passed: false },
          ],
        },
      ],
      attention: [
        { label: "T003 · Checks failed", detail: "unit tests failed", address: "t3", tone: "error" },
      ],
      events: [{ text: "Started T002 on kepard-agents", at: now }],
    },
  ];
}

export function demoText() {
  const [p] = demo();
  return [
    "Factory · Demo · " + p.repo,
    ...p.jobs.flatMap((j) => [
      `${j.id} · ${j.issue} · ${j.status}`,
      taskMeta(j),
      ...j.checks.map((c) => `${c.passed ? "✓" : "✗"} ${c.name}`),
    ]),
  ].join("\n");
}

export const refreshIntervals = {
  resources: 5000,
  usage: 10000,
  quality: 60000,
  github: 60000,
  cron: 60000,
  commits: 15000,
};

export function sessionStats(value, note) {
  const count = /^([\d,]+) tokens$/.exec(value)?.[1];
  const amount = Number(count?.replaceAll(",", ""));
  const tokens = !count
    ? "N/A tok"
    : amount >= 1e6
      ? (amount / 1e6).toFixed(1) + "M tok"
      : amount >= 1e3
        ? (amount / 1e3).toFixed(1) + "k tok"
        : count + " tok";
  const proc = note
    ?.replace(/\s*· local tree$/, "")
    .replace(" CPU avg", " CPU")
    .replace("Process usage unavailable", "")
    .replace(/\s+·\s+/, "  ");
  return [tokens, proc].filter(Boolean).join(" · ");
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
  const n = parseFloat(value);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
}

export function statusTone(value) {
  if (/failure|error|changes.requested|failed|outdated|rejected/i.test(value)) return "ansi1";
  if (/held|parked|blocked|needs|required|unavailable/i.test(value)) return "blocked";
  if (/success|approved|passed|finished|ready|merged/i.test(value)) return "done";
  if (/building|in.review|pending|in.progress|queued|running/i.test(value)) return "working";
  return "muted";
}
