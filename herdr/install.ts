import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

const root = import.meta.dir;
const home = resolve(process.env.HERDR_APP_HOME || join(homedir(),".config/herdr-app"));
const source = (p:string) => readFileSync(join(root,p),"utf8");
const profile = process.argv.includes("--profile");
const files = new Map<string,string>();
const tools = ["node","codex","agy","gh","git"].map(name => Bun.which(name)).filter(Boolean) as string[];
files.set("factory/local.json", JSON.stringify({bun:process.execPath,dirs:[...new Set(tools.map(f=>dirname(f)))]}));
for (const name of ["adapters.ts","bridge.ts"]) files.set("factory/"+name,source("factory/"+name));
for (const name of ["factory-bar","factory-panel"]) {
  for (const file of ["mod.json","main.js"]) {
    const path = "mods/"+name+"/"+file;
    files.set(path,source(path));
  }
}
files.set("mods/factory-panel/countdown.js",source("mods/factory-panel/countdown.js"));
if (profile) {
  for (const path of ["themes/dank-theme.json","themes/dank-theme-dark.json","settings.json"])
    files.set(path,source(path));
}
const keyFile = join(home,"keys.json");
const keys = JSON.parse(source("keys.json"));
if (!profile && existsSync(keyFile)) {
  const current = JSON.parse(readFileSync(keyFile,"utf8"));
  current.global ??= {};
  for (const key of ["ctrl-alt-f"]) {
    if (current.global[key] && current.global[key] !== keys.global[key] &&
        current.global[key] !== keys.global[key].replace("factory-bar.", "factory-bar:"))
      throw Error("Shortcut already in use: "+key);
    current.global[key] = keys.global[key];
  }
  files.set("keys.json",JSON.stringify(current,null,2)+"\n");
} else files.set("keys.json",source("keys.json"));
files.set("layouts/custom.json",source("layouts/custom.json"));

const backup = join(home,"factory-backups",new Date().toISOString().replaceAll(":","-"));
const changed = [];
for (const [path, content] of files) {
  const destination = join(home,path);
  if (existsSync(destination)) {
    if (!lstatSync(destination).isFile()) throw Error("Expected a regular file at "+path);
    const before = readFileSync(destination,"utf8");
    if (before === content) continue;
    const archive = join(backup,path);
    mkdirSync(dirname(archive),{recursive:true,mode:0o700});
    writeFileSync(archive,before,{mode:0o600,flag:"wx"});
  }
  changed.push([destination,content] as const);
}
for (const [destination,content] of changed) {
  mkdirSync(dirname(destination),{recursive:true});
  const tmp = destination+".new-"+process.pid;
  writeFileSync(tmp,content,{mode:0o600,flag:"wx"});
  renameSync(tmp,destination);
}
console.log("Installed",changed.length,"changed files.");
if (existsSync(backup)) console.log("Prior files:",backup);
