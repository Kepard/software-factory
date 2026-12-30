# Home software factory

This is my adaptation of the [Software Factory starter](https://github.com/EvgeniiRay/software-factory)
by [EvgeniiRay](https://github.com/EvgeniiRay). The original commits and [MIT license](LICENSE) are preserved.

I use one factory across my repositories. Codex and Antigravity work in separate Git worktrees
through herdr-core. Each project keeps its own GitHub Issues and test commands. The
[Factory panel](herdr/README.md) shows questions, checks, recovery alerts and resource usage.

This is the first working version. I'll keep adapting it as I use it on real projects.
The [factory spec](specs/001-fleet/spec.md) records the current design decisions.
The [issue tracker](https://github.com/Kepard/software-factory/issues) covers changes to the factory itself.

## Before you start

Install Git, [Bun](https://bun.sh) 1.3 or newer, [herdr-core](https://github.com/herdrdev/herdr-core),
the [GitHub CLI](https://cli.github.com) and the configured coding agents. Sign in to GitHub with `gh auth login`.
Check that `origin` points to the GitHub project that owns the work.

```sh
bun install --cwd fleet --frozen-lockfile
bun fleet setup
bun run --cwd fleet check
bun test herdr
```

## Run a feature

Open the project in Herdr and start your agent there. Give it the path to the
[fleet skill](.agents/skills/fleet/SKILL.md) if the factory lives in a separate checkout.
For example, with both checkouts in the same parent folder, you can say

> Use ../software-factory/.agents/skills/fleet/SKILL.md for this repo.
> I want users to export their filtered orders to CSV. Review my spec if one exists.
> Show me the proposed GitHub issues and tests before starting the build.

The agent checks the spec with a critic, asks about unresolved requirements and previews
the plan. Check the repository name, the scope and the tests before approving publication
and the build. The lead can then assign independent tasks in parallel.

### Connect a project once

Run these checks in the project. Set `factory` to the absolute path of this checkout.

```sh
factory="$HOME/dev/software-factory"
git remote get-url origin
git status --short --branch
git show main:fleet.quality.json
bun "$factory/fleet/cli.ts" backlog
```

Confirm that `origin` belongs to the project and that GitHub Issues is enabled.
Use a clean checkout with a local `main` branch. Add `.fleet/` to the project's
`.gitignore` to keep drafts and queued messages private.

If the policy is missing, ask the agent to map the project's existing test and build
commands to `fleet.quality.json`. Review it before adding it to the project's local
`main`. The [policy reader](fleet/quality.ts) requires a `baseline` object with
`unit`, `integration`, `e2e`, `regression`, `types`, `lint`, `security` and `build`.
Each entry is an argument array such as `["bun", "test"]`. For an approved exclusion,
use a specific reason such as `"N/A: no browser interface"`. Put additional command
arrays in `extra`, or use `[]`. Run each command locally first.

### Follow a build

Open **Factory** with **Ctrl+Alt+F**. The lead handles routine technical choices.
You can change a lead decision in **Questions**. Only you can approve changes to
requirements, major architecture, privacy, security, costs, destructive actions or deployment.
If a terminal shows a permission dialog, inspect it in Herdr. The factory waits for you.

Use these commands from the same project checkout in a terminal outside its fleet.

| Command | When to use it |
|---|---|
| `bun "$factory/fleet/cli.ts" view --once` | Check progress, questions, queued messages and review status. |
| `bun "$factory/fleet/cli.ts" down` | Stop this clone's agents and watchdog. Branches, issues and worktrees remain. |
| `bun "$factory/fleet/cli.ts" up specs/002-export` | Restart the lead and watchdog on the original feature branch with the approved spec folder. Replace the example name. |

After a restart, the lead checks the existing worktrees before restarting unfinished tasks.
Each task needs independent review and passing checks on its current revision. The lead
repeats these checks for the combined feature before updating local `main`.
The workflow leaves pushes, pull requests and deployments separate.

## Task tracking

Run the commands from the owning project's checkout. When working in another repo, replace
`bun fleet` with `bun /path/to/software-factory/fleet/cli.ts`. The tracker reads the current
checkout's GitHub origin and scopes issue numbers to that repository.

Use the [plan skill](.agents/skills/plan/SKILL.md) to prepare an unpublished issue proposal.
The temporary JSON lines in `.fleet/drafts/<name>.jsonl` stay out of Git. GitHub Issues
is the only source of task status. Once published, update the issues directly.

| Command | Behavior |
|---|---|
| `bun fleet backlog` | Read unassigned issues with the fleet label. List ready tasks first, then dependencies and holds. |
| `bun fleet track specs/001-fleet` | Preview the issue titles and dependencies. |
| `bun fleet backlog --preview specs/001-fleet` | Include the draft in a read-only backlog preview. |
| `bun fleet track specs/001-fleet --create` | After approval, create missing issues and one tracking issue with a checklist. |
| `bun fleet finish T002` | Close the matching issue after the task branch adds commits and merges into the current feature branch. |

The tracker skips assigned tasks and tasks labelled `fleet:active`. Set the issue's `Held` field
to pause a task. Closed dependencies marked as unplanned do not count as completed.
The scheduler calls `rememberBase` before it creates each worktree. Without the saved start,
`finish` refuses to close an issue. A squash merge does not preserve the required ancestry.
Keep ordinary GitHub issues and pull requests in their owning project. Only issues with the
`fleet` label and structured task data enter the scheduler. The tracker links the tasks.
Check the combined merge before closing the tracker. Leave paused or rejected work open.

## The prompts

These are the original setup instructions. Once the factory is installed, use the feature workflow above.

| # | Prompt | What your agent builds |
|---|---|---|
| 1 | [Set up herdr-core](prompts/1-set-up-herdr-core.md) | Background agents, and an agent for each role |
| 2 | [Spec and grill your fleet](prompts/2-spec-and-grill-your-fleet.md) | A spec with your decisions, and the rules in `AGENTS.md` |
| 3 | [Build task tracking](prompts/3-build-task-tracking.md) | Repository-scoped GitHub Issues and backlog |
| 4 | [Connect the agents](prompts/4-connect-the-agents.md) | Pulses, questions, reports, worktrees and a watchdog |
| 5 | [Build the fleet view](prompts/5-build-the-fleet-view.md) | Connect live fleet events to the Herdr mods |
| 6 | [Build your first feature](prompts/6-build-your-first-feature.md) | Real work. From here you type one sentence: "I want ..." |
| 7 | [Show the fleet](prompts/7-show-the-fleet.md) | A demo: different agents build a small app together, ask you a question and recover from a crash |

## Skills

I maintain my shared coding skills in [Kepard/kstack](https://github.com/Kepard/kstack).
Its [manifest](https://github.com/Kepard/kstack/blob/main/stack.json) lists external skills
and their upstream sources. See the [sync instructions](https://github.com/Kepard/kstack#usage)
to install or update them.

The factory keeps its project-specific workflow in [`.agents/skills/`](.agents/skills/).
`fleet` coordinates `spec-it`, `grill` and `plan`. The bundled copies of
[`humanizer`](https://github.com/blader/humanizer) and
[`asd-ste100`](https://github.com/danyuchn/asd-ste100-skill) retain their own MIT licenses.

## Good to know

- hc is not a sandbox. An agent can do what your account can do.
- Each agent uses your own plan or API credit. The lead chooses concurrency based on capacity and task dependencies.
- herdr-core is a preview (0.x), so its commands can change.

## License

[MIT](LICENSE). The copied skills keep their own license files.
