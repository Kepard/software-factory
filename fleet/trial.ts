// Explicit integration run only. Never inherit a real HC socket, Git settings or GitHub credentials.
import { strict as assert } from "node:assert";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./config";
import { baseline } from "./quality";
import { taskBody } from "./tasks";

const tmp = mkdtempSync("/tmp/fleet-test-"),
  app = join(tmp, "app"),
  bin = join(tmp, "bin");
const env: Record<string, string> = {
  HOME: tmp,
  SHELL: "/bin/sh",
  TERM: "xterm-256color",
  LANG: "C.UTF-8",
  PATH: bin + ":" + process.env.PATH,
  HC_SESSION: "fleet-test",
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const k of ["CONFIG", "STATE", "CACHE", "DATA", "RUNTIME"]) {
  const dir = join(tmp, k);
  env["XDG_" + k + (k === "RUNTIME" ? "_DIR" : "_HOME")] = dir;
  mkdirSync(dir, { mode: 0o700 });
}
mkdirSync(app);
mkdirSync(bin);
const file = join(tmp, "issue.json");
const cli = join(app, "fleet/cli.ts");
function run(args: string[], cwd = app, terminal?: string, fail = false) {
  const result = Bun.spawnSync(args, {
    cwd,
    env: terminal ? { ...env, HC_TERMINAL_ID: terminal } : env,
    timeout: 35000,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = result.stdout.toString().trim(),
    err = result.stderr.toString().trim();
  if (result.success === fail) throw Error(args.join(" ") + " failed expectation. " + out + " " + err);
  return fail ? err : out;
}
const hc = (...args: string[]) => JSON.parse(run(["hc", ...args]));
const git = (cwd: string, ...args: string[]) => run(["git", ...args], cwd);
const fleet = (...args: string[]) => run([process.execPath, cli, ...args]);
const reject = (...args: string[]) => run([process.execPath, cli, ...args], app, undefined, true);
const list = () => hc("ls").terminals as { address: string; name: string }[];
function agent(suffix: string) {
  const a = list().find((x) => x.name?.endsWith("." + suffix));
  if (!a) throw Error("No live " + suffix);
  return hc("get", a.address);
}
async function waitFor(test: () => boolean, label: string) {
  for (let i = 0; i < 120; i++) {
    if (test()) return;
    await Bun.sleep(125);
  }
  throw Error("Timed out waiting for " + label);
}
const read = (address: string) => run(["hc", "read", address]);
const issue = {
  number: 1,
  title: "T001 Add result",
  state: "open",
  labels: [{ name: "fleet" }],
  assignees: [],
  body: taskBody({
    spec: "one",
    id: "T001",
    title: "Add result",
    files: ["result"],
    do: "Write result",
    check: "Check result",
    agent: "builderonly",
  }),
};

let running = false;
try {
  cpSync(join(root, "fleet"), join(app, "fleet"), {
    recursive: true,
    filter: (f) => !f.endsWith("node_modules"),
  });
  cpSync(join(root, "roles"), join(app, "roles"), { recursive: true });
  mkdirSync(join(app, "specs/one"), { recursive: true });
  writeFileSync(join(app, "specs/one/spec.md"), "Add result.");
  writeFileSync(file, JSON.stringify(issue));
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/usr/bin/env python3",
      "import json,sys",
      "file=" + JSON.stringify(file),
      "item=json.load(open(file))",
      "method=sys.argv[sys.argv.index('--method')+1]",
      "path=sys.argv[sys.argv.index('--method')+2]",
      "if path=='repos/test/scratch': print(json.dumps(dict(full_name='test/scratch',permissions=dict(push=True),has_issues=True)))",
      "elif method=='GET' and path.startswith('repos/test/scratch/issues?'): print(json.dumps(item))",
      "elif method=='PATCH' and path=='repos/test/scratch/issues/1':",
      " item.update(json.load(sys.stdin)); json.dump(item,open(file,'w')); print(json.dumps(item))",
      "else: sys.exit(1)",
    ].join("\n"),
    { mode: 0o700 },
  );
  const script = join(tmp, "actor.py");
  writeFileSync(
    script,
    [
      "import os,tty,re,time",
      "tty.setraw(0)",
      "def status(s): os.write(1, ('\\x1b]7501;state='+s+'\\x07').encode())",
      "status('idle')",
      "buf=b''",
      "while True:",
      " data=os.read(0,8192)",
      " if not data: break",
      " buf+=data",
      " if b'\\r' not in data and b'\\n' not in data: continue",
      " if not buf.strip(): buf=b''; continue",
      " status('working'); time.sleep(.15)",
      " match=re.search(rb'then code ([a-f0-9]{12})',buf)",
      " if match: os.write(1,b'\\r\\nAPPROVE '+match[1]+b'\\r\\n'); time.sleep(.35)",
      " if b'Q1 answer' in buf: os.write(1,b'\\r\\nANSWER RECEIVED\\r\\n')",
      " os.write(1,b'\\r\\nRECEIVED\\r\\n'); status('done'); buf=b''",
    ].join("\n"),
  );
  const line = "python3 " + script;
  writeFileSync(
    join(app, "fleet.config.json"),
    JSON.stringify({
      stalledMinutes: 15,
      roles: { lead: "fake", builder: "fake", reviewer: "fake", critic: "fake" },
      agents: {
        fake: { executable: "python3", start: line, readOnly: line },
        builderonly: { executable: "python3", start: line },
      },
    }),
  );
  const failing = join(tmp, "fail"),
    extra = join(tmp, "extra");
  const checks = Object.fromEntries(
    baseline.map((k) => [k, k === "unit" ? ["test", "-f", "result"] : "N/A: scratch fixture"]),
  );
  writeFileSync(
    join(app, "fleet.quality.json"),
    JSON.stringify({
      baseline: checks,
      extra: [
        ["test", "!", "-e", failing],
        ["test", "-e", extra],
      ],
    }),
  );
  writeFileSync(extra, "");
  git(app, "init", "-b", "main");
  git(app, "config", "user.name", "Test");
  git(app, "config", "user.email", "test@example.invalid");
  git(app, "remote", "add", "origin", "https://github.com/test/scratch.git");
  git(app, "add", ".");
  git(app, "commit", "-m", "fixture");
  const base = git(app, "rev-parse", "HEAD");
  hc("server", "start");
  running = true;
  assert.equal(list().length, 0);
  const other = hc("run", "--bg", "--name", "unrelated", "--", "sleep", "300").address;
  assert.match(reject("up", "specs/one"), /feature branch/);
  git(app, "switch", "-c", "work");
  fleet("up", "specs/one");
  fleet("up", "specs/one");
  assert.equal(list().length, 3);
  const lead = agent("lead");
  const leadRun = (...args: string[]) => run([process.execPath, cli, ...args], app, lead.address);
  leadRun("start", "builder", "--task", "T001");
  const builder = agent("t001"),
    cwd = builder.cwd;
  assert.equal(builder.labels.agent, "builderonly");
  assert.notEqual(cwd, app);
  await waitFor(() => read(builder.address).includes("RECEIVED"), "builder");
  assert.equal(builder.notify, false);
  console.log("Isolated core, idempotent up, separate worktree, initial message passed");
  const act = (...args: string[]) => run([process.execPath, cli, ...args], cwd, builder.address);
  act("pulse", "build", "Creating result", "--progress", "40");
  assert.match(fleet("view", "--once"), /40% Creating result/);
  assert.equal(
    act("ask", "Which result?", "--why", "Choose format", "--option", "plain", "--option", "json"),
    "Q1",
  );
  assert.match(fleet("view", "--once"), /routine choice for the lead/);
  assert.match(reject("decide", "Q1", "2", "--why", "Test"), /lead terminal/);
  leadRun("decide", "Q1", "2", "--why", "The reader expects JSON");
  await waitFor(() => read(builder.address).includes("ANSWER RECEIVED"), "answer");
  writeFileSync(join(cwd, "result"), "{}");
  git(cwd, "add", "result");
  git(cwd, "commit", "-m", "result");
  act("report", "Added result, check passed");
  console.log("Pulse, question, numbered answer, commit and report passed");
  assert.match(reject("merge", "T001"), /approval/);
  async function review(id: string) {
    leadRun("start", "reviewer", ...(id === "feature" ? ["--feature"] : ["--task", id]));
    const reviewer = agent(id.toLowerCase() + "-reviewer");
    assert.equal(reviewer.labels.agent, "fake");
    await waitFor(
      () =>
        hc("get", reviewer.address).status?.state === "done" &&
        read(reviewer.address).includes("APPROVE ") &&
        !fleet("view", "--once").includes("Queued " + reviewer.address),
      "approval",
    );
  }
  await review("T001");
  writeFileSync(failing, "");
  assert.match(reject("check", "T001"), /Required check failed/);
  assert.match(reject("merge", "T001"), /approval/);
  assert.equal(git(app, "rev-parse", "HEAD"), base);
  rmSync(failing);
  console.log(leadRun("check", "T001"));
  console.log(leadRun("merge", "T001"));
  writeFileSync(join(cwd, "unfinished"), "keep");
  console.log(leadRun("finish", "T001"));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).state, "closed");
  assert(existsSync(join(cwd, "unfinished")));
  await review("feature");
  console.log(leadRun("check", "feature"));
  writeFileSync(join(app, "result"), "{}\n");
  git(app, "commit", "-am", "new change");
  assert.match(reject("merge", "feature"), /approval/);
  assert.equal(git(app, "rev-parse", "main"), base);
  await review("feature");
  console.log(leadRun("check", "feature"));
  console.log(leadRun("merge", "feature"));
  assert.equal(git(app, "rev-parse", "main"), git(app, "rev-parse", "work"));
  fleet("down");
  fleet("down");
  assert.deepEqual(
    list().map((t) => t.address),
    [other],
  );
  console.log("Stale approval blocked, combined change merged, unrelated terminal preserved");
} catch (e) {
  if (running) for (const t of list()) console.error(t.name, read(t.address).slice(-600));
  throw e;
} finally {
  if (running) hc("server", "stop");
  rmSync(tmp, { recursive: true, force: true });
}
