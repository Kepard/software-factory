import { resolve } from "node:path";
import { describe, marker, parseIssues, readDraft, taskBody, validate, type Issue, type Task } from "./tasks";

export function repoName(origin: string) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-zA-Z0-9-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin);
  const repo = match?.[1];
  if (!repo || repo.endsWith("/..") || repo.endsWith("/.") || repo.toLowerCase() === "evgeniiray/software-factory")
    throw Error("Set origin to the project's own GitHub repository.");
  return repo;
}

export function git(cwd:string,...args:string[]) {
  const run = Bun.spawnSync(["git",...args],{cwd,stderr:"pipe",stdout:"pipe"});
  if (!run.success) throw Error("Git could not run " + args[0] + ". Check the branch and task references.");
  return run.stdout.toString().trim();
}

function taskRef(id:string) {
  if (!/^T\d{3,}$/.test(id)) throw Error("Invalid task ID.");
  return "refs/fleet/base/" + id;
}

// Step 4 calls this immediately before creating a worktree. Never overwrite another start.
export function rememberBase(cwd:string,id:string) {
  const head = git(cwd,"rev-parse","HEAD");
  git(cwd,"update-ref",taskRef(id),head,"");
  return head;
}

export function requireMerged(cwd:string,id:string) {
  const target = git(cwd,"symbolic-ref","--short","HEAD");
  if (target === id || target === "main" || /^T\d+$/.test(target))
    throw Error("Finish the task from its feature branch.");
  const base = git(cwd,"rev-parse","--verify",taskRef(id)+"^{commit}");
  const tip = git(cwd,"rev-parse","--verify","refs/heads/"+id+"^{commit}");
  if (tip === base || git(cwd,"merge-base",base,tip) !== base)
    throw Error(id + " has no new commits based on the saved start.");
  if (git(cwd,"merge-base",tip,"HEAD") !== tip) throw Error(id + " is not merged into " + target + ".");
}

export type Api = {
  repo:string;
  issues:()=>Promise<Issue[]>;
  ensureLabel:()=>Promise<void>;
  create:(title:string,body:string)=>Promise<number>;
  close:(number:number)=>Promise<void>;
};

export function github(cwd:string):Api {
  const origin = () => repoName(git(cwd,"remote","get-url","origin"));
  const repo = origin();
  async function request(path:string, method="GET", data?:object, pages=false) {
    const args = ["gh","api","--hostname","github.com","--method",method,"repos/"+repo+path];
    if (pages) args.push("--paginate","--jq",".[] | @json");
    if (data) args.push("--input","-");
    const p = Bun.spawn(args,{cwd,stdout:"pipe",stderr:"pipe",timeout:60000,
      stdin:data ? new Blob([JSON.stringify(data)]) : "ignore",env:{...process.env,GH_PROMPT_DISABLED:"1"}});
    const [code,out,err] = await Promise.all([p.exited,new Response(p.stdout).text(),new Response(p.stderr).text()]);
    if (code !== 0) {
      const status = err.match(/HTTP \d{3}/)?.[0] ?? "connection error";
      throw Error("GitHub " + method + " failed for " + repo + " (" + status + "). " +
        (method === "GET" ? "Check gh auth status and repository access." : "Check the live issues before you retry."));
    }
    if (pages) return out.trim() ? out.trim().split(/\r?\n/).map(s=>JSON.parse(s)) : [];
    return JSON.parse(out);
  }
  let nextWrite = 0;
  async function write(path:string,method:string,data:object) {
    if (nextWrite > Date.now()) await Bun.sleep(nextWrite-Date.now());
    const info = await request("");
    if (origin() !== repo || info.full_name.toLowerCase() !== repo.toLowerCase() ||
        !info.has_issues || info.archived || !info.permissions?.push)
      throw Error("Cannot verify the writable issue target " + repo + ".");
    const result = await request(path,method,data);
    nextWrite = Date.now()+2500;
    return result;
  }
  return {
    repo,
    issues:()=>request("/issues?state=all&labels=fleet&per_page=100","GET",undefined,true),
    async ensureLabel() {
      const labels = await request("/labels?per_page=100","GET",undefined,true);
      if (!labels.some((l:{name:string})=>l.name==="fleet"))
        await write("/labels","POST",{name:"fleet",color:"2e9160",description:"Software factory tasks"});
    },
    async create(title,body) {
      const item = await write("/issues","POST",{title,body,labels:["fleet"]});
      if (!item.labels?.some((l:{name:string})=>l.name==="fleet"))
        throw Error("GitHub did not apply the fleet label to issue #" + item.number + ".");
      return item.number;
    },
    async close(number) {
      await write("/issues/"+number,"PATCH",{state:"closed",state_reason:"completed"});
    }
  };
}

export async function track(api:Api, spec:string, draft:Task[], mode:"preview"|"publish"|"backlog") {
  const {tasks,indexes,byId} = parseIssues(await api.issues());
  const pending: Task[] = [];
  const ids = new Set<string>();
  for (const [i,t] of draft.entries()) {
    if (ids.has(t.id)) throw Error("Draft line "+(i+1)+" repeats "+t.id+".");
    ids.add(t.id);
    const old = byId.get(t.id);
    if (old && (old.spec !== spec || old.title !== t.title))
      throw Error("Draft line "+(i+1)+" conflicts with "+api.repo+"#"+old.number+".");
    if (!old) pending.push({...t, number:undefined});
  }
  validate([...pending,...tasks]);
  const combined = [...tasks,...pending].sort((a,b)=>Number(a.id.slice(1))-Number(b.id.slice(1)));
  if (mode === "backlog") return "Preview only · "+api.repo+"\n"+describe(api.repo,combined);
  const index = indexes.get(spec);
  if (index && pending.length) throw Error("This plan already has a tracking issue. Use a new spec for additional tasks.");
  const result = [(mode==="publish" ? "Publishing to " : "Preview only · ") + api.repo];
  if (mode==="publish" && (pending.length || !index)) await api.ensureLabel();
  for (const t of combined.filter(t=>t.spec===spec)) {
    const title = t.id+" "+t.title;
    if (!t.number && mode==="publish") t.number = await api.create(title,taskBody(t));
    result.push((t.number ? "#"+t.number : "New") + "  " + title +
      (t.after?.length ? " · after "+t.after.join(", ") : "")+(t.held ? " · held: "+t.held : ""));
  }
  const title = "Track "+spec;
  let number = index?.number;
  if (!index && mode==="publish") {
    const checklist = combined.filter(t=>t.spec===spec).map(t=>"- [ ] #"+t.number);
    number = await api.create(title,[marker(spec,"index"),"",...checklist].join("\n"));
  }
  result.push((number ? "#"+number : "New")+"  "+title);
  return result.join("\n");
}

export async function finish(api:Api,root:string,ref:string,expectedId?:string) {
  const {tasks} = parseIssues(await api.issues());
  const task = tasks.find(t => ref === t.id || ref === "#"+t.number || ref === api.repo+"#"+t.number);
  if (!task || !task.number) throw Error("No matching fleet issue in "+api.repo+".");
  if (expectedId && expectedId!==task.id) throw Error("The issue changed. Verify the task ID.");
  if (task.closed) return api.repo+"#"+task.number+" is already closed.";
  if (task.held || task.after?.some(id=>!tasks.some(t=>t.id===id && t.closed && !t.canceled)))
    throw Error("Resolve the hold or dependencies first.");
  requireMerged(root,task.id);
  await api.close(task.number);
  return "Closed "+api.repo+"#"+task.number+" ("+task.id+").";
}

export async function tracker(args:string[], cwd=process.cwd()) {
  const [action,first,second] = args;
  const root = resolve(cwd,git(cwd,"rev-parse","--show-toplevel"));
  const api = github(root);
  if (action==="backlog" && args.length===1)
    return describe(api.repo,parseIssues(await api.issues()).tasks);
  if (action==="finish" && args.length===2 && first) return finish(api,root,first);
  const preview = action==="backlog" && first==="--preview" && args.length===3;
  const path = preview ? second : first;
  if (preview || (action==="track" && (args.length===2 || (args.length===3 && second==="--create")))) {
    const spec = /^specs[\\/]([a-z0-9][a-z0-9_-]*)[\\/]?$/.exec(path ?? "")?.[1];
    if (!spec) throw Error("Use a spec folder such as specs/001-fleet.");
    const draft = readDraft(root,spec,api.repo);
    return track(api,spec,draft,preview ? "backlog" : second==="--create" ? "publish" : "preview");
  }
  throw Error("Run bun fleet backlog [--preview specs/<name>], track specs/<name> [--create] or finish T001.");
}
