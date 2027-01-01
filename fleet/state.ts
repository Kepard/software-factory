import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { HcError, rpc, type Worker } from "./hc";
import { git } from "./tracker";

export function project(cwd = process.cwd()) {
  const root = realpathSync(git(cwd, "rev-parse", "--show-toplevel"));
  const common = realpathSync(resolve(cwd, git(cwd, "rev-parse", "--git-common-dir")));
  const main = dirname(common);
  const slug = basename(main)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 16);
  const hash = Bun.hash(main).toString(36).padStart(10, "0").slice(-9);
  return { root, main, common, slug, hash, fleet: "fleet-" + slug + "-" + hash };
}
export type Project = ReturnType<typeof project>;

export function nameOf(p: Project, short: string) {
  if (!/^[a-z0-9_-]{1,19}$/.test(short)) throw Error("Invalid terminal suffix.");
  return p.slug.slice(0, 21 - short.length) + "-" + p.hash + "." + short;
}

export type CheckResult = { name: string; passed: boolean };

export type Job = {
  id: string;
  issue: string;
  title?: string;
  agent: string;
  machine: string;
  cwd: string;
  remoteCwd?: string;
  target: string;
  files: string[];
  parallel: boolean;
  builder?: string;
  reviewer?: string;
  start: number;
  end?: number;
  review?: {
    verdict: "approve" | "reject";
    summary: string;
    head: string;
    target: string;
    at: number;
  };
  checks?: {
    head: string;
    target: string;
    passed: boolean;
    results: CheckResult[];
    at: number;
  };
  retries: number;
  parked?: string;
  merged?: string;
};

export type State = {
  spec?: string;
  branch?: string;
  jobs: Record<string, Job>;
  events: { at: number; text: string }[];
};

export function empty(): State {
  return { jobs: {}, events: [] };
}

export function clean(text: string, max = 500) {
  return String(text ?? "")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim()
    .slice(0, max);
}

export function event(s: State, text: string) {
  s.events.push({ at: Date.now(), text: clean(text, 300) });
  s.events = s.events.slice(-60);
}

export class Store {
  constructor(
    readonly name: string,
    private call = rpc,
  ) {}

  async read() {
    const { value, version } = await this.call("doc.get", { name: this.name });
    return { state: (value ?? empty()) as State, version };
  }

  async update<T>(change: (s: State) => T): Promise<T> {
    for (let i = 0; i < 16; i++) {
      const { state, version } = await this.read();
      const before = JSON.stringify(state);
      const result = change(state);
      if (before === JSON.stringify(state)) return result;
      try {
        await this.call("doc.set", { name: this.name, version, value: state });
        return result;
      } catch (e) {
        if (!(e instanceof HcError && e.kind === "conflict")) throw e;
        await Bun.sleep(10 * (i + 1));
      }
    }
    throw Error("Too many concurrent updates. Try again.");
  }
}

export async function workers(p: Project, all = false): Promise<Worker[]> {
  const { terminals } = await rpc("terminal.list", { all, labels: { fleet: p.fleet } });
  return terminals.filter((t) => t.labels?.fleet === p.fleet);
}

export async function signalAttention(p: Project, reason: string) {
  const list = await workers(p);
  const lead = list.find((t) => t.state === "live" && t.labels.role === "lead");
  if (!lead) return;
  await rpc("terminal.label", {
    terminal: lead.address,
    labels: { "factory.attention": clean(reason, 80) },
  });
}
