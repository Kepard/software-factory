import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backlog, describe, marker, parseIssues, readDraft, taskBody, validate, type Issue, type Task } from "./tasks";
import { finish, rememberBase, repoName, requireMerged, track, type Api } from "./tracker";

const spec = "001-test";
const first: Task = {id:"T001",spec,title:"Define types",files:["types.ts"],do:"Define input. FR-001",check:"bun test"};
const second: Task = {...first,id:"T002",title:"Read input",after:["T001"],files:["input.ts"],parallel:true};
const repo = "org/app";

function fake(target=repo) {
  const issues:Issue[] = [];
  const writes:string[] = [];
  const api:Api = {
    repo:target, issues:async()=>issues,
    async ensureLabel() { writes.push("label"); },
    async create(title,body) {
      const number = issues.length+1;
      issues.push({number,title,body,labels:[{name:"fleet"}],assignees:[],state:"open"});
      writes.push("issue "+number);
      return number;
    },
    async close(number) { issues[number-1]!.state="closed"; writes.push("close "+number); },
  };
  return {api,issues,writes};
}

test("parse only labelled tasks and exclude the tracker and pull requests",async()=>{
  const {api,issues} = fake();
  await track(api,spec,[first,second],"publish");
  expect(first.number).toBeUndefined();
  expect(second.number).toBeUndefined();
  const parsed = parseIssues([...issues,{...issues[0]!,pull_request:{}},{...issues[0]!,labels:[]}]);
  expect(parsed.indexes.get(spec)?.number).toBe(3);
  expect(parsed.tasks).toHaveLength(2);
  expect(parsed.tasks[1]).toMatchObject({...second,number:2});
  expect(parsed.tasks[0]?.do).toBe(first.do);
  expect(issues[2]?.body).toContain("- [ ] #2");
  expect(taskBody(second)).toContain(marker(spec,"T002"));
  expect(() => parseIssues([{...issues[0]!,body:taskBody(first).replace("Files:","Bad:")}])).toThrow("#1");
});

test("reject duplicates and unknown, self or later dependencies before writes",async()=>{
  const {api,writes} = fake();
  await expect(track(api,spec,[first,first],"publish")).rejects.toThrow("line 2");
  for (const id of ["T001","T002","T003"]) {
    await expect(track(api,spec,[{...first,after:[id]},second],"publish")).rejects.toThrow("line 1");
  }
  expect(writes).toEqual([]);
  expect(()=>validate([first,{...first,spec:"002-next"}])).toThrow("repeats");
});

test("sort ready, waiting and held tasks, excluding assigned and closed issues",()=>{
  const held = {...second,id:"T003",held:"user decision"};
  const items = [held,second,first,{...first,id:"T004",assigned:true},{...first,id:"T005",closed:true}];
  expect(backlog(items).map(x=>[x.state,x.reason])).toEqual([["ready",""],["waiting","T001"],["held","user decision"]]);
  expect(backlog([{...first,closed:true},second])[0]?.state).toBe("ready");
  expect(backlog([{...first,closed:true,canceled:true},second])[0]?.state).toBe("waiting");
});

test("preview does not write, repeated publication skips existing tasks and tracker",async()=>{
  const {api,writes,issues} = fake();
  expect(await track(api,spec,[first,second],"preview")).toContain("New  Track");
  expect(await track(api,spec,[first,second],"backlog")).toContain("waiting");
  expect(writes).toHaveLength(0);
  await api.create("T001 "+first.title,taskBody(first));
  await track(api,spec,[first,second],"publish");
  const count = writes.length;
  await track(api,spec,[first,second],"publish");
  expect(writes.length).toBe(count);
  expect(issues.length).toBe(3);
  expect(describe(repo,parseIssues(issues).tasks)).toContain("org/app#2");
  issues[0]!.assignees = [{}];
  expect(describe(repo,parseIssues(issues).tasks)).not.toContain("org/app#1");
});

test("bind drafts to origin and reject unsafe or upstream targets",()=>{
  expect(repoName("git@github.com:org/app.git")).toBe(repo);
  expect(repoName("https://github.com/org/app")).toBe(repo);
  for (const url of ["https://github.com/EvgeniiRay/software-factory.git","https://example.com/org/app","https://github.com/org/.."])
    expect(()=>repoName(url)).toThrow();
  const temp=mkdtempSync(join(tmpdir(),"proposal-"));
  try {
    const dir=join(temp,".fleet","drafts");
    mkdirSync(dir,{recursive:true});
    const path=join(dir,spec+".jsonl");
    writeFileSync(path,JSON.stringify({...first,repo,closed:true}));
    expect(readDraft(temp,spec,repo)[0]?.closed).toBeUndefined();
    expect(()=>readDraft(temp,spec,"org/other")).toThrow("Wrong repository");
    writeFileSync(path,"{}bad");
    expect(()=>readDraft(temp,spec,repo)).toThrow("line 1");
  } finally { rmSync(temp,{recursive:true,force:true}); }
});

test("finish requires new merged work, rejects squash, and closes only the correct issue",async()=>{
  const root=mkdtempSync(join(tmpdir(),"fleet-merge-"));
  function git(...args:string[]) {
    const run=Bun.spawnSync(["git","-c","user.name=Test","-c","user.email=test@example.invalid",
      "-c","commit.gpgsign=false","-c","core.hooksPath="+join(root,"no-hooks"),...args],{cwd:root});
    if (run.exitCode) throw Error(run.stderr.toString());
    return run.stdout.toString().trim();
  }
  const commit=(text:string)=>{
    writeFileSync(join(root,"file"),text);
    git("add","file");
    git("commit","-m",text);
  };
  try {
    const a=fake(), b=fake("org/second");
    for (const x of [a,b]) await track(x.api,spec,[first],"publish");
    git("init","-b","feature");
    commit("base");
    const base=rememberBase(root,"T001");
    expect(()=>rememberBase(root,"T001")).toThrow();
    git("branch","T001");
    await expect(finish(a.api,root,"T001")).rejects.toThrow("no new commits");
    git("switch","T001");
    commit("task");
    expect(()=>requireMerged(root,"T001")).toThrow("feature branch");
    git("switch","feature");
    await expect(finish(a.api,root,"T001")).rejects.toThrow("not merged");
    git("switch","-c","squashed",base);
    git("merge","--squash","T001");
    git("commit","-m","squashed change");
    expect(()=>requireMerged(root,"T001")).toThrow("not merged");
    expect(a.issues[0]?.state).toBe("open");
    git("switch","feature");
    git("merge","--ff-only","T001");
    await expect(finish(a.api,root,"org/second#1")).rejects.toThrow("No matching");
    expect(await finish(a.api,root,"org/app#1")).toContain("Closed");
    expect(a.issues[0]?.state).toBe("closed");
    expect(b.issues[0]?.state).toBe("open");
    expect(await finish(a.api,root,"T001")).toContain("already closed");
    expect(git("status","--short")).toBe("");
  } finally { rmSync(root,{recursive:true,force:true}); }
});
