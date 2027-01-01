# Home software factory

One lead coordinates builders across your trusted LAN machines using [herdr-core](https://github.com/herdrdev/herdr-core) (`hc`).
GitHub Issues hold the tasks. Normal Git worktrees separate the edits. Standard `git bundle` piped over `hc` syncs branches across LAN machines without pushing to GitHub. Reviews, checks, and local merges run on the machine that started the build.

This is a simplified adaptation of [EvgeniiRay’s Software Factory](https://github.com/EvgeniiRay/software-factory).
The original starter is archived in [starter/](starter/README.md).

## How it works

| Piece | Where it lives | What it does |
|---|---|---|
| Task tracker | [tasks.ts](fleet/tasks.ts), [tracker.ts](fleet/tracker.ts) | Reads and updates structured GitHub Issues in the owning repository. |
| Config & templates | [fleet.config.json](fleet.config.json), [config.ts](fleet/config.ts), [roles/](roles/) | Defines agents, LAN machine priority, and installs role prompts into `hc templates`. |
| LAN Git sync | [sync.ts](fleet/sync.ts) | Picks the least-loaded available machine (`kepard-agents` first, spilling over to `kepard-pc`) and syncs full Git branches over `hc` with `git bundle`. |
| Scheduler | [scheduler.ts](fleet/scheduler.ts) | Creates worktrees, launches builders via `hc run`, collects remote commits, and cleans up on finish. |
| Review & checks | [quality.ts](fleet/quality.ts) | Launches watchable read-only reviewers, reads `VERDICT: APPROVE` / `REJECT`, runs `fleet.quality.json` checks on the exact commit, caps retries at 1 correction, and fast-forward merges locally. |
| Status doc | [state.ts](fleet/state.ts) | Stores active jobs and recent events in one small `hc doc` for the Herdr panel. |
| Herdr UI | [herdr/](herdr/README.md) | Pinned host resources + attention banner, and 3 focused tabs (`Build`, `Quotas`, `Repo`). |

Everything else—agent-to-agent messaging (`hc send`), event-driven waiting (`hc wait --children`), blocked/exit notifications, and live agent views—uses `herdr-core` and Herdr natively.

### Using the factory on other repositories

This repository stays in one checkout (for example `~/dev/software-factory`) and drives any number of other projects without copying factory code into them. Each target repository keeps its own GitHub Issues, feature branches, and `fleet.quality.json` on `main`.

For single-repo work, open that repository in Herdr and run `bun ~/dev/software-factory/fleet/cli.ts up specs/<name>` to start its **Lead** (the per-project orchestrator). For work spanning multiple repositories, start the **Coordinator** from your workspace root (`hc run --bg --name coordinator fleet-coordinator "<goal>"`): it talks to you for priorities, starts each project's Lead inside its own repo, tracks cross-repo dependencies, and waits on them through `hc`.

```mermaid
flowchart TD
    You["Owner (goals & approvals)"] --> Coord["Coordinator (fleet-coordinator)"]
    Coord --> LeadA["Project A · Lead (fleet-lead)"]
    Coord --> LeadB["Project B · Lead (fleet-lead)"]
    LeadA --> ResA["Researcher (read-only)"]
    LeadA --> BuildA["Builders (local or kepard-agents)"]
    LeadA --> RevA["Reviewer (read-only)"]
    BuildA --> ChecksA["fleet.quality.json checks -> local merge"]
    RevA --> ChecksA
```

## Setup

Install Git, [Bun](https://bun.sh) 1.3+, [herdr-core](https://github.com/herdrdev/herdr-core), the [GitHub CLI](https://cli.github.com), and your coding agents (`codex`, `agy`).

```sh
bun install --cwd fleet --frozen-lockfile
bun fleet setup
bun run --cwd fleet check
bun test herdr
```

`bun fleet setup` verifies your tools and installs `roles/*.md` into `~/.config/herdr-core/templates/` locally and on any connected LAN machines listed in `fleet.config.json`.

## Commands

Run commands in the project checkout (or replace `bun fleet` with `bun /path/to/software-factory/fleet/cli.ts` in another repo).

| Command | What it does |
|---|---|
| `bun fleet setup` | Check tools and install `hc templates` locally and on connected workers. |
| `bun fleet backlog` | List ready, waiting, and held GitHub Issues for this repo. |
| `bun fleet track specs/<name> [--create]` | Preview or publish GitHub Issues from `.fleet/drafts/<name>.jsonl`. |
| `bun fleet up specs/<name>` | Start the lead agent on the current feature branch. |
| `bun fleet start builder --task T001 [--agent codex-high] [--on kepard-pc]` | Create a worktree, sync if remote, and launch a builder. |
| `bun fleet collect T001` | Pull new commits from a remote builder back to the local worktree. |
| `bun fleet start reviewer --task T001` | Collect remote work if needed and open/reuse a read-only reviewer in Herdr. |
| `bun fleet check T001` | Read the reviewer verdict and run all checks in `fleet.quality.json`. |
| `bun fleet merge T001` | Fast-forward merge an approved, passing task into the feature branch (or `feature` into `main`). |
| `bun fleet finish T001` | Close the GitHub issue, stop task terminals, and remove clean worktrees. |
| `bun fleet resume-review T001 --why "<reason>"` | Clear a parked review hold after manual inspection. |
| `bun fleet attention ["<reason>"]` | Signal (or clear) a Herdr sound alert when owner input is needed in chat. |
| `bun fleet view [--once \| --demo]` | Open the Herdr Factory panel or print a terminal snapshot. |
| `bun fleet down` | Stop all live fleet terminals for this repository. |

## Project quality checks

Add `fleet.quality.json` to `main` in each managed repository with the named commands that must pass before any merge:

```json
{
  "checks": {
    "types": ["bun", "run", "typecheck"],
    "test": ["bun", "test"]
  }
}
```

## License

[MIT](LICENSE). Archived starter files in [starter/](starter/) keep their own licenses.
