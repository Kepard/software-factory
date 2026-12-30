import { resolve, delimiter } from "node:path";
import { command, instructions, isRole, parseConfig, repo, roles, root, terminalName, type Role } from "./config";
import { deliver, rpc } from "./hc";
import { tracker } from "./tracker";

const configPath = resolve(root, "fleet.config.json");
async function loadConfig() {
  return parseConfig(await Bun.file(configPath).json());
}

function version(tool: string) {
  const result = Bun.spawnSync([tool, "--version"], { cwd: root, timeout: 5000 });
  if (!result.success) throw new Error("Cannot run " + tool + " --version.");
  return result.stdout.toString().trim().split(/\r?\n/)[0]!;
}

async function setup() {
  let failures = 0;
  async function check(name: string, run: () => string | Promise<string>) {
    try {
      console.log("Ready", name, await run());
    } catch (error) {
      failures++;
      console.error("Unavailable", name, error instanceof Error ? error.message : error);
    }
  }

  await check("Git", () => version("git"));
  await check("GitHub CLI", () => version("gh"));
  await check("Bun", () => {
    if (!Bun.semver.satisfies(Bun.version, ">=1.3.0")) throw new Error("Install Bun 1.3 or later.");
    return Bun.version;
  });
  await check("herdr-core", () => version("hc"));
  await check("hc connection", async () => (await rpc("server.status")).version);
  await check("fleet.config.json", async () => {
    const config = await loadConfig();
    for (const agent of new Set(Object.values(config.roles))) {
      await check(agent, () => version(agent));
    }
    return roles.map(role => role + "=" + config.roles[role]).join(" ");
  });
  for (const role of roles) {
    await check("roles/" + role + ".md", async () => {
      await instructions(role);
      return "";
    });
  }
  if (failures) process.exitCode = 1;
}

function agentPath() {
  const path = process.env.PATH ?? "";
  if (process.platform !== "win32") return path;
  const git = Bun.spawnSync(["git", "--exec-path"]);
  if (!git.success) throw new Error("Cannot find Git. Check git --exec-path.");
  return resolve(git.stdout.toString().trim(), "../../../cmd") + delimiter + path;
}

async function start(role: Role, task: string) {
  const config = await loadConfig();
  const text = await instructions(role) + "\n\nTask\n" + task;
  const name = terminalName(role);
  const parent = process.env.HC_TERMINAL_ID;
  const { address } = await rpc("terminal.run", {
    name, cwd: root, parent, caller: parent, outlive_parent: true,
    line: command(config, role), env: { PATH: agentPath() },
    labels: { fleet: repo, role, agent: config.roles[role], task: "manual" },
  });
  console.log("Started", name, "(" + address + ")");
  await deliver(address, name, text);
  console.log("Sent the task. Check the answer with hc read " + name);
}

try {
  const [action, role, ...parts] = Bun.argv.slice(2);
  const task = parts.join(" ").trim();
  if (action === "setup" && !role) await setup();
  else if (action === "start" && role && isRole(role) && task) await start(role, task);
  else if (action && ["track","backlog","finish"].includes(action)) console.log(await tracker(Bun.argv.slice(2)));
  else throw new Error("Use bun fleet setup, start, backlog, track or finish.");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
