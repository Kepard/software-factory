import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Draft = {
  id: string;
  title: string;
  files: string[];
  do: string;
  check: string;
  after?: string[];
  held?: string;
  parallel?: boolean;
  agent?: string;
};
export type Task = Draft & {
  spec: string;
  number?: number;
  closed?: boolean;
  assigned?: boolean;
  canceled?: boolean;
};
export type Issue = {
  number: number;
  title: string;
  body: string | null;
  state: string;
  state_reason?: string | null;
  labels: { name: string }[];
  assignees: unknown[];
  pull_request?: unknown;
};

const idPattern = /^T(?:00[1-9]|0[1-9]\d|[1-9]\d{2,})$/;
const specPattern = /^[a-z0-9][a-z0-9_-]*$/;
const line = (s: unknown): s is string =>
  typeof s === "string" && s.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s);
const source = (task: Task, i: number) => task.number ? "Issue #" + task.number : "Draft line " + (i+1);

export function validate(tasks: Task[]) {
  const seen = new Map<string, Task>();
  for (const [i,t] of tasks.entries()) {
    const where = source(t,i);
    if (!idPattern.test(t.id) || !specPattern.test(t.spec) || ![t.title,t.do,t.check].every(line) ||
        !Array.isArray(t.files) || !t.files.length || !t.files.every(line) ||
        (t.agent !== undefined && !/^[a-z0-9_-]+$/.test(t.agent)) ||
        (t.held !== undefined && !line(t.held)) || (t.parallel !== undefined && typeof t.parallel !== "boolean") ||
        (t.after !== undefined && (!Array.isArray(t.after) || !t.after.every(line)))) {
      throw Error(where + " has an invalid task. Check the ID, title, files, work and check.");
    }
    if (seen.has(t.id)) throw Error(where + " repeats " + t.id + ".");
    seen.set(t.id,t);
  }
  for (const [i,t] of tasks.entries()) {
    for (const dep of t.after ?? []) {
      if (!seen.has(dep) || Number(dep.slice(1)) >= Number(t.id.slice(1)))
        throw Error(source(t,i) + " waits for an unknown or later task " + dep + ".");
    }
  }
  return seen;
}

// Drafts are unpublished proposals. No task state is ever read from the draft.
export function readDraft(root: string, spec: string, repo: string): Task[] {
  if (!specPattern.test(spec)) throw Error("Specify a folder such as specs/001-fleet.");
  const name = join(root,".fleet","drafts",spec+".jsonl");
  let text: string;
  try { text = readFileSync(name,"utf8"); }
  catch { throw Error("No pending issue draft for " + spec + ". Follow the plan skill."); }
  return text.trimEnd().split(/\r?\n/).map((raw,i) => {
    let v;
    try { v = JSON.parse(raw); }
    catch { throw Error("Invalid JSON on draft line " + (i+1) + "."); }
    if (v?.repo !== repo) throw Error("Wrong repository on draft line " + (i+1) + ".");
    const {id,title,files,do:work,check,after,held,parallel,agent} = v;
    return { spec,id,title,files,do:work,check,after,held,parallel,agent };
  });
}

export const marker = (spec:string,id:string) => "<!-- fleet:v1 " + spec + " " + id + " -->";

export function taskBody(t: Task) {
  return [
    marker(t.spec,t.id),
    "Files: " + JSON.stringify(t.files),
    "Do: " + t.do,
    "Check: " + t.check,
    "After: " + (t.after ?? []).join(", "),
    "Held: " + (t.held ?? ""),
    ...(t.agent ? ["Agent: "+t.agent] : []),
    "Parallel: " + (t.parallel ? "yes" : "no"),
  ].join("\n\n");
}

export function parseIssues(issues: Issue[]) {
  const tasks: Task[] = [];
  const indexes = new Map<string,Issue>();
  for (const item of issues) {
    if (item.pull_request || !item.labels.some(x=>x.name==="fleet")) continue;
    const body = (item.body ?? "").replaceAll("\r","");
    const head = body.split("\n")[0]!;
    if (!head.startsWith("<!-- fleet:")) continue;
    const match = /^<!-- fleet:v1 ([a-z0-9_-]+) (\w+) -->$/.exec(head);
    if (!match) throw Error("Invalid fleet header in issue #" + item.number + ".");
    const spec = match[1]!, id = match[2]!;
    if (id === "index") {
      if (indexes.has(spec)) throw Error("Duplicate tracking issue for " + spec + ".");
      indexes.set(spec,item);
      continue;
    }
    const field = (name:string) => {
      const prefix = name + ":";
      const lines = body.split("\n").filter(l=>l.startsWith(prefix));
      if (lines.length !== 1) throw Error("Check " + name + " in issue #" + item.number + ".");
      return lines[0]!.slice(prefix.length).trim();
    };
    let files;
    try { files = JSON.parse(field("Files")); }
    catch { throw Error("Invalid Files in issue #" + item.number + "."); }
    const parallel = field("Parallel");
    if (!["yes","no"].includes(parallel)) throw Error("Check Parallel in issue #" + item.number + ".");
    const after = field("After");
    tasks.push({
      id, spec, number:item.number, title:item.title.replace(new RegExp("^"+id+" +"),""),files,
      do:field("Do"),check:field("Check"), after:after ? after.split(/,\s*/) : [],
      agent:/^Agent:/m.test(body) ? field("Agent") : undefined,
      held:field("Held") || undefined, parallel:parallel==="yes",
      assigned:!!item.assignees.length || item.labels.some(l=>l.name==="fleet:active"),
      closed:item.state==="closed", canceled:item.state_reason==="not_planned",
    });
  }
  return { tasks, indexes, byId:validate(tasks) };
}

export function backlog(tasks: Task[]) {
  const byId = validate(tasks);
  return tasks.filter(t=>!t.closed && !t.assigned).map(task=>{
    const missing = (task.after ?? []).filter(id=>{
      const dep = byId.get(id)!;
      return !dep.closed || dep.canceled;
    });
    const rank = task.held ? 2 : missing.length ? 1 : 0;
    return { task, rank, state:["ready","waiting","held"][rank]!, reason:task.held || missing.join(", ") };
  }).sort((a,b)=>a.rank-b.rank || a.task.id.localeCompare(b.task.id, "en", {numeric:true}));
}

export function describe(repo:string, tasks:Task[]) {
  return backlog(tasks).map(({task:t,state,reason}) =>
    [state, t.number ? repo+"#"+t.number : "draft", t.id, t.title, reason && "("+reason+")"].filter(Boolean).join(" ")
  ).join("\n") || "No unassigned open fleet issues in " + repo + ".";
}
