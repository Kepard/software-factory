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

export type Question = {
  id: string;
  from: string;
  address: string;
  text: string;
  why: string;
  options: string[];
  onlyUser: boolean;
  at: number;
  answer?: { text: string; by: "rule" | "user"; at: number; reason?: string };
};
export type Job = {
  id: string;
  issue: string;
  agent: string;
  start: number;
  end?: number;
  cwd: string;
  target: string;
  files: string[];
  parallel: boolean;
  builder?: string;
  reviewer?: string;
  report?: string;
  review?: string;
  reviewHead?: string;
  reviewTarget?: string;
  nonce?: string;
  approved?: string;
  merged?: string;
  evidence?: {
    head: string;
    target: string;
    policy: string;
    passed: boolean;
    checks: string[];
    remaining?: string[];
    at: number;
  };
};
export type Pending = { id: string; to: string; text: string; claimed?: number; uncertain?: boolean };
export type State = {
  spec?: string;
  branch?: string;
  pulses: Record<string, { step: string; text: string; progress: number; at: number }>;
  questions: Question[];
  jobs: Record<string, Job>;
  queue: Pending[];
  processed: string[];
  alerts: string[];
  ignored: string[];
  reactions: Record<string, number>;
  events: { at: number; text: string }[];
};
export function empty(): State {
  return {
    pulses: {},
    questions: [],
    jobs: {},
    queue: [],
    processed: [],
    alerts: [],
    ignored: [],
    reactions: {},
    events: [],
  };
}
export function event(s: State, text: string) {
  s.events.push({ at: Date.now(), text: clean(text, 500) });
  s.events = s.events.slice(-100);
}
export function clean(text: string, max = 2000) {
  if (typeof text !== "string") throw Error("Expected text.");
  return text
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
    .trim()
    .slice(0, max);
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
  // Mutators may run more than once. Keep external effects outside this loop.
  async update<T>(change: (s: State) => T): Promise<T> {
    for (let i = 0; i < 32; i++) {
      const { state, version } = await this.read();
      const before = JSON.stringify(state);
      const result = change(state);
      if (before === JSON.stringify(state)) return result;
      try {
        await this.call("doc.set", { name: this.name, version, value: state });
        return result;
      } catch (e) {
        if (!(e instanceof HcError && e.kind === "conflict")) throw e;
        await Bun.sleep(Math.random() * Math.min(100, 5 * (i + 1)));
      }
    }
    throw Error("Too many concurrent updates. Try again.");
  }
}

export async function workers(p: Project, all = false) {
  const { terminals } = await rpc("terminal.list", { all, labels: { fleet: p.fleet } });
  return terminals.filter((t) => !t.address.includes("/") && t.labels?.fleet === p.fleet);
}
export async function identity(p: Project): Promise<Worker | undefined> {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) return;
  const agent = await rpc("terminal.get", { terminal });
  if (!agent.labels?.role) return;
  if (agent.labels.fleet !== p.fleet) throw Error("The agent belongs to another clone.");
  return agent;
}
export function authorize(actor: Worker | undefined) {
  if (actor && actor.labels.role !== "lead") throw Error("Only the user or lead can do this.");
}
