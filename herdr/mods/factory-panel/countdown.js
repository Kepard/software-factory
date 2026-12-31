export function countdown(reset, now = Date.now()) {
  if (!Number.isFinite(reset)) return "";
  const remaining = reset - now;
  if (remaining <= 0) return "Reset due";
  if (remaining < 60000) return "Resets in <1m";
  const minutes = Math.ceil(remaining / 60000);
  const parts = [[Math.floor(minutes / 1440), "d"], [Math.floor(minutes / 60) % 24, "h"], [minutes % 60, "m"]];
  return "Resets in " + parts.filter(([n]) => n).map(([n, unit]) => n + unit).join(" ");
}

// Use the computer's offset at the event, including daylight saving changes.
export function localStamp(instant) {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return "Time unavailable";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
