import { expect, test } from "bun:test";
import { ready } from "./scheduler";
import { empty } from "./state";

test("independent tasks run in parallel while overlapping files and dependencies wait", () => {
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    id: "T00" + (i + 1),
    spec: "test",
    title: "test",
    do: "test",
    check: "test",
    files: ["src/" + i],
    parallel: true,
    after: i === 5 ? ["T001"] : [],
  }));
  tasks[4]!.files = ["src/0/other"];

  const a = empty();
  const b = empty();
  for (const task of tasks.slice(0, 4)) {
    expect(ready(tasks, a)).toContain(task);
    a.jobs[task.id] = {
      ...task,
      issue: "a#" + task.id,
      start: 1,
      agent: "codex",
      machine: "kepard-agents",
      cwd: "",
      target: "feature/test",
      parallel: true,
      retries: 0,
    };
  }
  expect(ready(tasks, a)).toHaveLength(0);
  expect(ready([tasks[0]!], b)).toHaveLength(1);

  a.jobs.T001!.end = 100;
  expect(ready([tasks[0]!], a)).toHaveLength(0);
});
