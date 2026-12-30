import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { feature, verifyTree } from "./scheduler";
import { revisions } from "./quality";
import { empty, project } from "./state";
import { git, rememberBase, requireMerged } from "./tracker";

test("task and combined revisions require a clean checkout and a real change", () => {
  const tmp = mkdtempSync(join(tmpdir(), "workflow-")),
    root = join(tmp, "app");
  try {
    git(tmp, "init", "-b", "main", root);
    git(root, "config", "user.name", "test");
    git(root, "config", "user.email", "test@example.invalid");
    git(root, "commit", "--allow-empty", "-m", "init");
    expect(() => feature(root)).toThrow();
    git(root, "switch", "-c", "feature");
    const s = empty(),
      p = project(root),
      cwd = join(tmp, "." + p.fleet + "-T001");
    s.spec = "one";
    s.branch = "feature";
    s.jobs.T001 = {
      id: "T001",
      agent: "fake",
      issue: "app#1",
      cwd,
      target: "feature",
      files: [],
      parallel: true,
      start: 0,
    };
    rememberBase(root, "T001");
    git(root, "worktree", "add", "-b", "T001", cwd);
    verifyTree(p, "T001", cwd);
    expect(() => revisions(p, s, "T001")).toThrow();
    writeFileSync(join(cwd, "code"), "test");
    expect(() => revisions(p, s, "T001")).toThrow();
    git(cwd, "add", "code");
    git(cwd, "commit", "-m", "test");
    const task = revisions(p, s, "T001");
    expect(() => requireMerged(root, "T001")).toThrow();
    git(root, "merge", "--ff-only", task.head);
    requireMerged(root, "T001");
    expect(revisions(p, s, "feature").head).toBe(task.head);
  } finally {
    rmSync(tmp, { recursive: true });
  }
});
