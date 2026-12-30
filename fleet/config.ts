import { basename, resolve } from "node:path";

export const root = resolve(import.meta.dir, "..");
export const repo = basename(root).toLowerCase().replace(/[^a-z0-9._-]/g, "-");
export const roles = ["lead", "builder", "reviewer", "critic"] as const;
export type Role = typeof roles[number];

type Agent = { start: string; readOnly?: string; executable?: string };
export type Config = {
  roles: Record<Role, string>;
  agents: Record<string, Agent>;
  stalledMinutes: number;
};

export function isRole(value: string): value is Role {
  return roles.some(role => role === value);
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseConfig(value: unknown): Config {
  const config = value as Config;
  if (!config?.agents || !config.roles) {
    throw new Error("Specify agents and roles in fleet.config.json.");
  }
  if ("builders" in config) throw new Error("Remove builders. The scheduler uses available capacity.");
  if (!Number.isSafeInteger(config.stalledMinutes) || config.stalledMinutes < 1)
    throw new Error("Set stalledMinutes to a positive integer.");
  for (const role of roles) {
    const name = config.roles[role];
    const agent = config.agents[name];
    if (!hasText(name) || !hasText(agent?.start)) {
      throw new Error("Specify an agent with a start command for " + role + ".");
    }
    if ((role === "reviewer" || role === "critic") && !hasText(agent.readOnly)) {
      throw new Error("Specify a readOnly command for " + role + ".");
    }
  }
  return config;
}

export function command(config: Config, role: Role) {
  const agent = config.agents[config.roles[role]]!;
  return role === "reviewer" || role === "critic" ? agent.readOnly! : agent.start;
}

export async function instructions(role: Role) {
  const path = resolve(root, "roles", role + ".md");
  const body = (await Bun.file(path).text()).trim();
  if (!body || body.split(/\r?\n/).length > 10) {
    throw new Error("Use 1 to 10 lines in " + path + ".");
  }
  return body;
}

export function terminalName(role: Role) {
  return repo.slice(0, 31 - role.length) + "." + role;
}
