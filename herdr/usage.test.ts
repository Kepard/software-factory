import { test, expect } from "bun:test";
import { quotaRows, agyRows } from "./factory/adapters";
import { countdown } from "./mods/factory-panel/countdown.js";
import { collect } from "./factory/bridge";

test("session quota resets count down from a single cached timestamp", () => {
  const end = Date.UTC(2027, 0, 3);
  const a = quotaRows({ primary:{used_percent:30,window_minutes:300,resets_at:end/1000} });
  const b = agyRows({ command:{ data:{ groups:[{ name:"Group", buckets:[
    {remaining_fraction:0.7,reset_time:new Date(end).toISOString()}] }] } } });
  for (const [row] of [a,b]) {
    expect(row![1]).toBe("70% left");
    expect(countdown(row![3], end - 90060000)).toBe("Resets in 1d 1h 1m");
    expect(countdown(row![3], end - 3600000)).toBe("Resets in 1h");
    expect(countdown(row![3], end - 5000)).toBe("Resets in <1m");
    expect(countdown(row![3], end)).toBe("Reset due");
  }
  expect(countdown(undefined)).toBe("");
  expect(countdown(NaN)).toBe("");
});

test("Commits reads the local Git log", async () => {
  const data = await collect({section:"commits",cwd:process.cwd(),roots:[process.cwd()],agents:[]});
  expect(data[0].title).toEndWith("Recent commits");
  expect(data[0].rows[0][1]).toMatch(/^[a-f0-9]+$/);
});
