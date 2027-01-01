import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HcError, type rpc } from "./hc";
import { event, nameOf, project, Store } from "./state";
import { git } from "./tracker";

test("simultaneous writers retry conflicts without losing state", async () => {
  let version = 0;
  let value: unknown = null;
  let conflicts = 0;
  const call = (async (m: string, args: any) => {
    if (m === "doc.get") return { version, value: structuredClone(value) };
    if (args.version !== version) {
      conflicts++;
      throw new HcError("retry", "conflict");
    }
    value = args.value;
    return { version: ++version };
  }) as typeof rpc;
  const store = new Store("test", call);
  await Promise.all(["a", "b", "c"].map((k) => store.update((s) => event(s, k))));
  expect(conflicts).toBeGreaterThan(0);
  expect((await store.read()).state.events.map((e) => e.text).sort()).toEqual(["a", "b", "c"]);
});

test("same issue number in two clones has distinct state, shared only by its worktrees", () => {
  const tmp = mkdtempSync(join(tmpdir(), "state-"));
  try {
    const a = join(tmp, "a", "Same repo with long name");
    const b = join(tmp, "b", "Same repo with long name");
    for (const dir of [a, b]) git(tmp, "init", "-b", "main", dir);
    git(
      a,
      "-c", "user.name=test",
      "-c", "user.email=test@example.invalid",
      "commit", "--allow-empty", "-m", "base",
    );
    git(a, "worktree", "add", "-b", "T001", join(tmp, "tree"));
    expect(project(a).fleet).toEqual(project(join(tmp, "tree")).fleet);
    expect(project(a).fleet).not.toEqual(project(b).fleet);
    for (const p of [project(a), project(b)]) {
      expect(p.fleet).toMatch(/^[a-z0-9._-]{1,32}$/);
      expect(nameOf(p, "t001-review")).toMatch(/^[a-z0-9._-]{1,32}$/);
    }
  } finally {
    rmSync(tmp, { recursive: true });
  }
});
