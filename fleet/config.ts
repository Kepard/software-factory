import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dir, "..");
export const roles = ["coordinator", "lead", "builder", "reviewer", "critic", "researcher"] as const;
export type Role = (typeof roles)[number];

export function isReadOnlyRole(role: Role) {
  return role === "reviewer" || role === "critic" || role === "researcher";
}

export type Agent = { start: string; readOnly?: string; executable?: string };
export type Config = {
  machines?: string[];
  roles: Record<Role, string>;
  agents: Record<string, Agent>;
};

export function isRole(value: string): value is Role {
  return roles.some((role) => role === value);
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseConfig(value: unknown): Config {
  const config = value as Config;
  if (!config?.agents || !config.roles) {
    throw new Error("Specify agents and roles in fleet.config.json.");
  }
  if (config.machines !== undefined) {
    if (!Array.isArray(config.machines) || config.machines.some((m) => !hasText(m))) {
      throw new Error("Specify machines as an array of hostnames in fleet.config.json.");
    }
  }
  for (const role of roles) {
    const name = config.roles[role];
    const agent = config.agents[name];
    if (!hasText(name) || !hasText(agent?.start)) {
      throw new Error("Specify an agent with a start command for " + role + ".");
    }
    if (isReadOnlyRole(role) && !hasText(agent.readOnly)) {
      throw new Error("Specify a readOnly command for " + role + ".");
    }
  }
  return config;
}

export async function loadConfig(path = resolve(root, "fleet.config.json")) {
  return parseConfig(await Bun.file(path).json());
}

export function adapter(config: Config, role: Role, override?: string) {
  const agent = override ?? config.roles[role];
  if (!Object.hasOwn(config.agents, agent)) throw new Error("Unknown agent: " + agent);
  const a = config.agents[agent]!;
  const command = isReadOnlyRole(role) ? a.readOnly : a.start;
  if (!hasText(command)) throw new Error("Agent " + agent + " has no read-only command for " + role + ".");
  return { agent, command, executable: a.executable ?? agent };
}

export function templateName(config: Config, role: Role, override?: string) {
  const agent = override ?? config.roles[role];
  return agent === config.roles[role] ? "fleet-" + role : "fleet-" + role + "-" + agent;
}

export async function instructions(role: Role) {
  const path = resolve(root, "roles", role + ".md");
  const body = (await Bun.file(path).text()).trim();
  if (!body) throw new Error("Empty role file: " + path);
  return body;
}

export function renderTemplate(name: string, description: string, command: string, body: string) {
  return [
    "---",
    "name: " + name,
    "description: " + description,
    "command: " + command,
    "---",
    "",
    body.trim(),
    "",
  ].join("\n");
}

export function templatesDir() {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "herdr-core", "templates");
}

export async function buildTemplates(config: Config) {
  const files = new Map<string, string>();
  for (const role of roles) {
    const body = await instructions(role);
    const readOnly = isReadOnlyRole(role);
    const defaultAgent = config.roles[role];
    const variants = Object.keys(config.agents).filter((agent) => {
      const a = config.agents[agent]!;
      return readOnly ? hasText(a.readOnly) : hasText(a.start);
    });
    for (const agent of variants) {
      const { command } = adapter(config, role, agent);
      const name = agent === defaultAgent ? "fleet-" + role : "fleet-" + role + "-" + agent;
      const desc = `Software factory ${role} (${agent})`;
      files.set(name + ".md", renderTemplate(name, desc, command, body));
    }
  }
  return files;
}

export async function installTemplates(config: Config, remotes: string[] = []) {
  const files = await buildTemplates(config);
  const dir = templatesDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  for (const [file, content] of files) {
    writeFileSync(join(dir, file), content, "utf8");
  }
  await Promise.all(
    remotes.flatMap((machine) =>
      [...files.entries()].map(async ([file, content]) => {
        const proc = Bun.spawn(
          ["hc", "file", "write", "--on", machine, ".config/herdr-core/templates/" + file],
          { stdin: Buffer.from(content), stdout: "pipe", stderr: "pipe", timeout: 15_000 },
        );
        if ((await proc.exited) !== 0) {
          throw new Error("Could not install template " + file + " on " + machine + ".");
        }
      }),
    ),
  );
  return [...files.keys()].sort();
}
