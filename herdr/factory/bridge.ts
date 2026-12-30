import { cpus, totalmem, freemem, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { existsSync, readFileSync, readdirSync, statfsSync, lstatSync } from "node:fs";
import { adapters, codexSession, descendants, output, processTable, type Row, type Agent } from "./adapters";

export function repository(url: string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url);
  if (!match || match[1]!.split("/").some(part => part === "." || part === "..")) return;
  return match[1];
}

const fmt = (n: number) => Math.round(n / 1024 ** 3 * 10) / 10 + " GB";
const pct = (n: number) => Math.round(100*n) + "%";
const stamp = (s: string) => new Date(s).toISOString().slice(5,16).replace("T"," ") + " UTC";
const git = (cwd: string, ...args: string[]) => output(["git","--no-optional-locks",...args],cwd);
const gh = async (repo: string, args: string[]) => JSON.parse(await output(["gh", ...args, "-R", repo], tmpdir()));
const simple = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0,200);
type Request = { cwd: string; agents: Agent[]; roots: string[]; section: string };
type Group = { title: string; rows: Row[]; error?: boolean };

async function resources(cwd: string) {
  const cpu = () => cpus().reduce(([idle,all],c) => [idle! + c.times.idle,
    all! + Object.values(c.times).reduce((a,b) => a+b,0)], [0,0]);
  const start = cpu();
  await Bun.sleep(200);
  const end = cpu(), disk = statfsSync(cwd);
  let available = freemem();
  if (process.platform === "linux") {
    const kB = /MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo","utf8"))?.[1];
    if (kB) available = Number(kB)*1024;
  }
  return [
    ["CPU", pct(1 - (end[0]!-start[0]!)/Math.max(1,end[1]!-start[1]!))],
    ["RAM", pct(1-available/totalmem()),fmt(totalmem()-available) + " of " + fmt(totalmem())],
    ["Disk",pct(1-disk.bfree/disk.blocks),fmt(disk.bavail*disk.bsize) + " free"],
  ];
}

async function usage(agents: Agent[]): Promise<Group[]> {
  const table = processTable();
  const rows = agents.map(a => {
    const tree = a.pid && descendants(table,a.pid);
    let kb = 0, cpu = 0;
    for (const line of table.trim().split("\n")) {
      const [pid,,rss,load] = line.trim().split(/\s+/).map(Number);
      if (tree && tree.has(pid!)) { kb += rss!; cpu += load!; }
    }
    const adapter = adapters.find(x => x.match.test(a.app));
    const tokens = /codex/i.test(a.app) && !agents.some(b => b !== a && b.cwd === a.cwd && b.app === a.app)
      ? codexSession(a.cwd,table,a.pid)?.tokens : undefined;
    return [(a.name || a.id) + " · " + (adapter?.name ?? a.app),
      Number.isFinite(tokens) ? tokens.toLocaleString("en-US") + " tokens" : "Tokens unavailable",
      kb ? Math.round(kb/1024) + " MB  ·  " + cpu.toFixed(1) + "% CPU avg · local tree" : "Process usage unavailable"] as Row;
  });
  const accounts = await Promise.all(adapters.map(async a => {
    const matched = agents.filter(t => a.match.test(t.app));
    const title = a.name + " · shared quota";
    try {
      const entries = await a.quota(matched,table);
      return { title, rows: entries.length ? entries : [["Unavailable",""] as Row] };
    } catch { return { title, rows: [], error: true }; }
  }));
  return [{ title:"Sessions", rows },...accounts];
}

export function schedules(source: string, file: string) {
  const workflow = Bun.YAML.parse(source) as any;
  const rows: Row[] = [];
  for (const entry of workflow?.on?.schedule ?? []) {
    if (typeof entry.cron !== "string") continue;
    const zone = entry.timezone || "UTC";
    const next = zone === "UTC" ? Bun.cron.parse(entry.cron) : null;
    rows.push([simple(String(workflow.name || file)),entry.cron, next ? "Next " + stamp(next.toISOString()) : zone]);
  }
  return rows;
}

function cron(root: string) {
  const path = join(root,".github/workflows");
  const rows: Row[] = [];
  if (!existsSync(path)) return rows;
  for (const file of readdirSync(path).filter(f => /\.ya?ml$/.test(f))) {
    const p = join(path,file);
    if (!lstatSync(p).isFile() || lstatSync(p).size > 512*1024) continue;
    rows.push(...schedules(readFileSync(p,"utf8"),file));
  }
  return rows;
}

async function project(root: string, section: string): Promise<Group[]> {
  const repo = repository(await git(root,"remote","get-url","origin").catch(()=>""));
  const label = repo ?? basename(root);
  const group = async (name:string, fn:()=>Promise<Row[]>):Promise<Group> => {
    const title = label + " · " + name;
    try { return { title,rows:await fn() }; }
    catch { return { title,rows:[],error:true }; }
  };
  if (section === "commits") return [await group("Recent commits",async () => {
    const log = await git(root,"log","-8","--format=%h%x09%cs%x09%s");
    return log.split("\n").map(line => {
      const [hash,date,...subject] = line.split("\t");
      return [simple(subject.join(" ")),hash!,date!] as Row;
    });
  })];
  const runs = async (scheduled = false):Promise<Row[]> => {
    const data = await gh(repo!,["run","list","--limit","6","--json","displayTitle,status,conclusion,createdAt,workflowName,event",
      ...(scheduled ? ["--event","schedule"] : [])]);
    return data.map((r:any) => [simple(r.workflowName || r.displayTitle),r.conclusion || r.status,stamp(r.createdAt)]);
  };
  if (section === "cron") {
    const local = await group("Schedules",async () => cron(root));
    return repo && local.rows.length ? [local,await group("Scheduled runs",()=>runs(true))] : [local];
  }
  if (!repo) return [{title:label,rows:[["No GitHub origin",""]]}];
  if (section === "quality") return Promise.all([
    group("CI runs",()=>runs()),
    group("Review & checks",async () => {
      const data = await gh(repo,["pr","list","--limit","8","--json","number,reviewDecision,statusCheckRollup"]);
      return data.flatMap((p:any) => [[ "#" + p.number, p.reviewDecision || "No review" ],
        ...(p.statusCheckRollup ?? []).map((r:any) => [simple(r.name || r.context || "Check"), r.conclusion || r.state || r.status])]);
    })
  ]);
  return Promise.all(["issue","pr"].map(type => group(type === "issue" ? "Open issues" : "Open PRs",async () => {
    const items = await gh(repo,[type,"list","--state","open","--limit","10","--json","number,title"]);
    return items.map((item:any) => [simple(item.title),"#" + item.number]);
  })));
}

export async function collect(input: Request) {
  if (input.section === "resources") return resources(input.cwd);
  if (input.section === "usage") return usage(input.agents);
  const roots = new Set<string>();
  for (const cwd of input.roots) {
    const root = await git(cwd,"rev-parse","--show-toplevel").catch(()=>"");
    if (root) roots.add(root);
  }
  if (!roots.size) return [{title:"Projects",rows:[["No local Git repository",""]]}];
  const groups = [];
  for (const root of roots) groups.push(...await project(root,input.section));
  return groups;
}

async function main() {
  const [action,value] = Bun.argv.slice(2);
  if (action === "collect") return collect(JSON.parse(value!));
  throw Error("Unknown request");
}
if (import.meta.main) {
  try { console.log(JSON.stringify(await main())); }
  catch { console.error("Could not complete the factory request."); process.exitCode = 1; }
}
