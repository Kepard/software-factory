export function countdown(reset, now = Date.now()) {
  if (!Number.isFinite(reset)) return "";
  const remaining = reset - now;
  if (remaining <= 0) return "Reset due";
  if (remaining < 60000) return "Resets in <1m";
  const minutes = Math.ceil(remaining / 60000);
  const parts = [[Math.floor(minutes / 1440), "d"], [Math.floor(minutes / 60) % 24, "h"], [minutes % 60, "m"]];
  return "Resets in " + parts.filter(([n]) => n).map(([n, unit]) => n + unit).join(" ");
}
