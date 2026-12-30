// Test the installed helper on an isolated core. Never connect to the desktop session.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { project, Store } from "../fleet/state";
import { git } from "../fleet/tracker";

const tmp = mkdtempSync("/tmp/panel-trial-");
const profile = join(tmp, "profile");
const env: Record<string, string> = {
  HOME: tmp,
  PATH: process.env.PATH!,
  HC_SESSION: "fleet-test",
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
// Launch every core client with the explicit scratch environment. This also
// isolates tools which cache environment variables at process startup.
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
  const server = JSON.parse(run("hc", "server", "start"));
  assert.equal(server.live, 0);
  running = true;
  assert.equal((await rpc("server.status", {})).core.id, server.core.id);
  assert.equal((await rpc("terminal.list", {})).terminals.length, 0);
  const agents = [];
  for (let i = 0; i < 5; i++) {
    const p = projects[i === 4 ? 1 : 0]!,
      task = "T00" + ((i % 4) + 1);
    const { address } = await rpc("terminal.run", {
      cwd: p.root,
      no_notify: true,
      labels: { fleet: p.fleet, task, role: "builder", agent: "fixture" },
      argv: [
        "python3",
        "-u",
        "-c",
        "print('\\x1b]7501;state=idle\\x07'); input(); print('DELIVERED'); print('\\x1b]7501;state=done\\x07'); input()",
      ],
    });
    agents.push({ address, p, task });
    await new Store(p.fleet, rpc as typeof import("../fleet/hc").rpc).update((s) => {
      s.jobs[task] = {
        id: task,
        issue: "demo/" + p.slug + "#" + (12 + (i % 4)),
        agent: "fixture",
        builder: address,
        cwd: p.root,
        start: Date.now(),
        target: "work",
        files: [],
        parallel: true,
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
  await Bun.sleep(200);
  const start = performance.now();
  const cli = join(import.meta.dir, "../fleet/cli.ts");
  await Promise.all(
    agents.map(async ({ p, address }, i) => {
      const cmd = Bun.spawn(
        [process.execPath, cli, "pulse", "test", "Worker " + i, "--progress", String(10 + i)],
        { cwd: p.root, env: { ...env, HC_TERMINAL_ID: address }, stdout: "ignore", stderr: "pipe" },
      );
      assert.equal(await cmd.exited, 0, await new Response(cmd.stderr).text());
    }),
  );
  const event = await new Response(watch.stdout).text();
  assert.equal(await watch.exited, 0, await new Response(watch.stderr).text());
  assert(JSON.parse(event).versions);
  const data = call("live", { roots });
  const ms = Math.ceil(performance.now() - start);
  assert.deepEqual(
    data.flatMap((p: any) => p.jobs.map((j: any) => j.pulse.progress)).sort(),
    [10, 11, 12, 13, 14],
  );
  assert(ms < 1000, "Pulse delivery took " + ms + " ms");
  console.log("Five concurrent pulses across two projects reached the installed helper in " + ms + " ms.");
  for (const a of [agents[0]!, agents[4]!]) {
    const cmd = Bun.spawnSync(
      [
        process.execPath,
        cli,
        "ask",
        "Which option?",
        "--why",
        "Test",
        "--option",
        "A",
        "--option",
        "B",
        "--only-user",
      ],
      { cwd: a.p.root, env: { ...env, HC_TERMINAL_ID: a.address } },
    );
    assert.equal(cmd.exitCode, 0, cmd.stderr.toString());
  }
  assert.equal(call("listen", { names }).pending, 2);
  const east = call("live", { roots })[0],
    q = east.questions[0];
  const choice = { fleet: east.fleet, root: east.root, id: q.id, at: q.at, address: q.address, value: "2" };
  call("answer", choice);
  const [a, b] = call("live", { roots });
  assert.equal(a.questions[0].answer.text, "B");
  assert.equal(b.questions[0].answer, undefined);
  assert.match((await rpc("terminal.read", { terminal: q.address, lines: 0 })).text, /DELIVERED/);
  assert.throws(() => call("answer", { ...choice, root: roots[1] }));
  console.log("Both projects used #12 and Q1. Only the selected terminal received the answer.");
} finally {
  if (running) run("hc", "server", "stop");
  rmSync(tmp, { recursive: true, force: true });
}
