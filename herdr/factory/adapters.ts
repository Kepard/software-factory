import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";

// Desktop launches may omit shell-managed tools (for example Bun or Node under nvm).
const local = join(import.meta.dir, "local.json");
if (existsSync(local)) {
  const { dirs } = JSON.parse(readFileSync(local,"utf8"));
  process.env.PATH = [...dirs, process.env.PATH].join(delimiter);
}

export type Agent = { id: string; pid?: number; app: string; cwd: string; state: string; name?: string };
export type Row = [string, string, string?, number?];

export function binary(name: string) {
  return Bun.which(name) ?? Bun.which(join(homedir(), ".local/bin", name));
}

export async function output(args: string[], cwd: string, timeout = 12000) {
  const proc = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "ignore",
    stdin: "ignore", timeout,
    env: { ...process.env, TZ: "UTC", GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0",
      HC_TERMINAL_ID: undefined, CODEX_THREAD_ID: undefined, CODEX_SESSION_ID: undefined } });
  const [code, data] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  if (code) throw Error(args[0] + " failed");
  return data.trim();
}

export function descendants(ps: string, root: number) {
  const children = new Map<number, number[]>();
  for (const line of ps.trim().split("\n")) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (!pid || !parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(pid);
  }
  const group = new Set([root]);
  for (const p of group) for (const child of children.get(p) ?? []) group.add(child);
  return group;
}

// Read only metadata and the last token event. Never use the most recent unrelated session.
function inspectRollout(file: string) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const block = (start: number, length: number) => {
      const buf = Buffer.alloc(Math.min(size, length));
      return buf.subarray(0, readSync(fd, buf, 0, buf.length, start)).toString();
    };
    const meta = JSON.parse(block(0, 512 * 1024).split("\n")[0]!).payload;
    if (meta.parent_thread_id || typeof meta.source !== "string" ||
        !/^[a-f0-9-]{36}$/.test(meta.id)) return;
    let usage,limits;
    for (const line of block(Math.max(0, size - 512 * 1024), 512 * 1024).split("\n").reverse()) {
      if (!line.includes('"token_count"')) continue;
      try {
        const { payload } = JSON.parse(line);
        if (payload?.type === "token_count") {
          if(payload.info && !usage) usage=payload;
          if(payload.rate_limits && !limits) limits=payload.rate_limits;
          if(usage && limits) break;
        }
      } catch { /* Partial record at a block boundary. */ }
    }
    return { cwd: meta.cwd, id: meta.id, tokens: usage?.info.total_token_usage?.total_tokens,
      limits };
  } finally { closeSync(fd); }
}

export function processTable() {
  if (process.platform === "win32") return "";
  const result = Bun.spawnSync(["ps", "-eo", "pid=,ppid=,rss=,pcpu=,comm="], { timeout: 2000 });
  return result.success ? result.stdout.toString() : "";
}

let cachedTable: string | undefined;
let cachedSessions = new Map<string, ReturnType<typeof readCodexSession>>();

function readCodexSession(cwd: string, table: string, pid?: number) {
  if (process.platform !== "linux") return;
  const base = resolve(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions") + sep;
  const owned = pid ? descendants(table, pid) : new Set<number>();
  const files = new Map<string, boolean>();
  for (const line of table.trim().split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields[4] !== "codex") continue;
    const dir = "/proc/" + Number(fields[0]) + "/fd";
    try {
      for (const fd of readdirSync(dir)) {
        try {
          const f = readlinkSync(join(dir, fd));
          if (f.startsWith(base) && /\/rollout-[^/]+\.jsonl$/.test(f))
            files.set(f, owned.has(Number(fields[0])) || !!files.get(f));
        } catch { /* File closed while we enumerated descriptors. */ }
      }
    } catch { /* Non-local process. */ }
  }
  const records = [];
  for (const [file, direct] of files) {
    try {
      const meta = inspectRollout(file);
      if (meta && realpathSync(meta.cwd) === realpathSync(cwd)) records.push({ ...meta, direct });
    } catch { /* Missing or incomplete session. */ }
  }
  const direct = records.filter((r) => r.direct);
  return direct.length === 1 ? direct[0] : !pid && records.length === 1 ? records[0] : undefined;
}

export function codexSession(cwd: string, table: string, pid?: number) {
  if (table !== cachedTable) {
    cachedTable = table;
    cachedSessions = new Map();
  }
  const key = `${pid ?? ""}\0${cwd}`;
  if (!cachedSessions.has(key)) cachedSessions.set(key, readCodexSession(cwd, table, pid));
  return cachedSessions.get(key);
}

export function quotaRows(limits: any): Row[] {
  return [limits?.primary, limits?.secondary].filter(x => x && Number.isFinite(x.used_percent) && Number.isFinite(x.window_minutes) && x.window_minutes>0)
    .map(x => [x.window_minutes % 1440 === 0 ? x.window_minutes/1440 + "d window" :
      x.window_minutes/60 + "h window", Math.round(100-x.used_percent) + "% left",
      "", x.resets_at ? x.resets_at * 1000 : undefined] as Row);
}

export function agyRows(data: any): Row[] {
  const rows: Row[] = [];
  for (const [i, group] of (data.command?.data?.groups ?? []).entries()) {
    for (const [j, bucket] of (group.buckets ?? []).entries()) {
      if (!Number.isFinite(bucket.remaining_fraction)) continue;
      rows.push([bucket.label || bucket.name?.replace(/ Limit Remaining$/i, "") || "Quota " + (i+1) + "." + (j+1),
        Math.round(bucket.remaining_fraction*100) + "% left",
        group.name || "", bucket.reset_time ? Date.parse(bucket.reset_time) : undefined]);
    }
  }
  return rows;
}

export const adapters = [
  {
    name: "Codex", match: /codex/i,
    tokens(agent:Agent,table:string) {
      return agent.pid ? codexSession(agent.cwd,table,agent.pid)?.tokens : undefined;
    },
    async quota(agents: Agent[], table: string) {
      for (const agent of agents) {
        const session = codexSession(agent.cwd, table, agent.pid);
        if (session?.limits) return quotaRows(session.limits);
      }
      return [];
    },
  },
  {
    name: "Antigravity", match: /antigravity|^agy$/i,
    async quota() {
      if (!binary("agy")) return [];
      return agyRows(JSON.parse(await output([binary("agy")!, "usage", "--json"], homedir())));
    },
  }
];
