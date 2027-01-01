import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "./config";
import { connectedMachines, hcCli } from "./hc";
import type { Job, Project } from "./state";
import { git } from "./tracker";

export function localMachine() {
  return hostname();
}

export function isLocal(machine?: string) {
  return !machine || machine === "local" || machine === localMachine();
}

export async function pickMachine(
  config: Config,
  jobs: Record<string, Pick<Job, "id" | "machine" | "end">>,
  override?: string,
  connected?: string[],
): Promise<string> {
  const local = localMachine();
  const online = connected ?? (await connectedMachines());

  if (override) {
    if (isLocal(override)) return local;
    if (online.includes(override)) return override;
    throw Error("Machine " + override + " is not connected in hc.");
  }

  const configured = config.machines?.length ? config.machines : [local];
  const candidates = configured.filter((m) => isLocal(m) || online.includes(m));
  if (!candidates.length) candidates.push(local);

  const active = new Map<string, number>();
  for (const job of Object.values(jobs)) {
    if (job.end !== undefined || job.id === "feature") continue;
    const m = isLocal(job.machine) ? local : job.machine;
    active.set(m, (active.get(m) ?? 0) + 1);
  }

  let best = candidates[0]!;
  let minLoad = Infinity;
  for (const m of candidates) {
    const key = isLocal(m) ? local : m;
    const load = active.get(key) ?? 0;
    if (load < minLoad) {
      minLoad = load;
      best = key;
    }
  }
  return best;
}

const pushScript = `
repo="$HOME/.local/share/fleet/repos/$1"
wt="$HOME/.local/share/fleet/worktrees/$1-$2"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
mkdir -p "$(dirname "$repo")" "$(dirname "$wt")"
if [ ! -d "$repo/.git" ]; then git init -q "$repo"; fi
git -C "$repo" fetch -q --force "$tmp" "HEAD:refs/heads/$2"
git -C "$repo" worktree remove --force "$wt" 2>/dev/null || rm -rf "$wt"
git -C "$repo" worktree add -q "$wt" "$2"
printf '%s\n' "$wt"
`;

const pullScript = `
wt="$1"
base="$2"
test -z "$(git -C "$wt" status --porcelain)" || { echo "Remote worktree has uncommitted changes." >&2; exit 1; }
head=$(git -C "$wt" rev-parse HEAD)
test "$head" != "$base" || { echo "Remote builder has no new commits." >&2; exit 1; }
git -C "$wt" merge-base --is-ancestor "$base" "$head" || { echo "Remote branch diverged from base." >&2; exit 1; }
git -C "$wt" bundle create - "$base..HEAD"
`;

export async function pushBundle(p: Project, machine: string, branch: string, localCwd: string) {
  const bundle = Bun.spawnSync(["git", "bundle", "create", "-", "HEAD"], {
    cwd: localCwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (!bundle.success) throw Error("Could not bundle branch " + branch + ".");
  const key = p.slug + "-" + p.hash;
  const out = await hcCli(
    ["exec", "--on", machine, "-i", "--", "sh", "-ec", pushScript, "fleet", key, branch],
    Buffer.from(bundle.stdout),
    90_000,
  );
  const remoteCwd = out.toString("utf8").trim();
  if (!remoteCwd) throw Error("Remote machine did not return a worktree path.");
  return remoteCwd;
}

export async function pullBundle(machine: string, remoteCwd: string, localCwd: string) {
  if (git(localCwd, "status", "--porcelain")) {
    throw Error("Local worktree has uncommitted changes. Clean it before collecting.");
  }
  const base = git(localCwd, "rev-parse", "HEAD");
  const bundle = await hcCli(
    ["exec", "--on", machine, "--", "sh", "-ec", pullScript, "fleet", remoteCwd, base],
    undefined,
    90_000,
  );
  const dir = mkdtempSync(join(tmpdir(), "fleet-bundle-"));
  const file = join(dir, "changes.bundle");
  try {
    writeFileSync(file, bundle);
    git(localCwd, "fetch", "-q", file, "HEAD");
    git(localCwd, "merge", "--ff-only", "FETCH_HEAD");
    return git(localCwd, "rev-parse", "HEAD");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function removeRemoteWorktree(p: Project, machine: string, remoteCwd: string) {
  const key = p.slug + "-" + p.hash;
  await hcCli(
    [
      "exec", "--on", machine, "--", "sh", "-c",
      'git -C "$HOME/.local/share/fleet/repos/$1" worktree remove --force "$2" 2>/dev/null || rm -rf "$2"',
      "fleet", key, remoteCwd,
    ],
    undefined,
    15_000,
  ).catch(() => {});
}
