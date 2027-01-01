// Test the installed helper on an isolated core. Never connect to the desktop session.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { event, project, Store } from "../fleet/state";
import { git } from "../fleet/tracker";

const tmp = mkdtempSync("/tmp/panel-trial-");
const profile = join(tmp, "profile");
const env: Record<string, string> = {
  HOME: tmp,
  PATH: process.env.PATH!,
  HC_SESSION: "panel-test",
  SHELL: "/bin/sh",
  HERDR_APP_HOME: profile,
  TERM: "xterm-256color",
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const k of ["CONFIG", "STATE", "CACHE", "DATA", "RUNTIME"]) {
  const dir = join(tmp, k);
  env["XDG_" + k + (k === "RUNTIME" ? "_DIR" : "_HOME")] = dir;
  mkdirSync(dir, { mode: 0o700 });
}

async function rpc(method: string, params: object) {
  const p = Bun.spawnSync(["hc", "connect"], {
    cwd: tmp,
    env,
    timeout: 5000,
    stdin: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"),
  });
  assert.equal(p.exitCode, 0, p.stderr.toString());
  const reply = JSON.parse(p.stdout.toString());
  assert(!reply.error, reply.error?.message);
  return reply.result;
}
function run(...args: string[]) {
  const p = Bun.spawnSync(args, { cwd: tmp, env, timeout: 15000 });
  if (!p.success) throw Error(p.stderr.toString());
  return p.stdout.toString();
}
const bridge = join(profile, "factory/bridge.ts");
const call = (action: string, data: object) =>
  JSON.parse(run(process.execPath, bridge, action, JSON.stringify(data)));

let running = false;
try {
  run(process.execPath, join(import.meta.dir, "install.ts"), "--profile");
  assert.match(
    run(process.execPath, join(import.meta.dir, "install.ts"), "--profile"),
    /Installed 0 changed files/,
  );

  const roots = ["east", "west"].map((n) => join(tmp, n));
  for (const dir of roots) git(tmp, "init", "-b", "main", dir);
  const projects = roots.map((r) => project(r));
  const names = projects.map((p) => p.fleet);

  run("hc", "server", "start");
  running = true;

  for (const [i, p] of projects.entries()) {
    await new Store(p.fleet, rpc as typeof import("../fleet/hc").rpc).update((s) => {
      s.jobs.T001 = {
        id: "T001",
        issue: `demo/${p.slug}#12`,
        title: "Task " + i,
        agent: "codex",
        machine: i === 0 ? "kepard-agents" : "kepard-pc",
        cwd: p.root,
        start: Date.now(),
        target: "work",
        files: [],
        parallel: true,
        retries: 0,
      };
    });
  }

  const { versions } = call("listen", { names });
  const watch = Bun.spawn([process.execPath, bridge, "listen", JSON.stringify({ names, versions })], {
    cwd: tmp,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5000,
  });
  await Bun.sleep(150);

  await new Store(projects[0]!.fleet, rpc as typeof import("../fleet/hc").rpc).update((s) => {
    s.jobs.T001!.parked = "Review rejected twice";
    event(s, "T001 parked");
  });

  const out = await new Response(watch.stdout).text();
  assert.equal(await watch.exited, 0, await new Response(watch.stderr).text());
  const update = JSON.parse(out);
  assert.equal(update.incidents, 1);

  const [east, west] = call("live", { roots });
  assert.equal(east.jobs[0].status, "Review parked");
  assert.equal(east.attention.length, 1);
  assert.equal(west.jobs[0].status, "Building");
  assert.equal(west.attention.length, 0);
  console.log("Herdr bridge live subscription and multi-project panel snapshot passed.");
} finally {
  if (running) run("hc", "server", "stop");
  rmSync(tmp, { recursive: true, force: true });
}
