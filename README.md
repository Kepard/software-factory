# Home software factory

This checkout runs coding agents through herdr-core. The [Factory panel](herdr/README.md)
adds resource usage, GitHub results, schedules and recent commits to Herdr. The [project spec](specs/001-fleet/spec.md)
records the decisions that override the original starter prompts.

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
Step 4 will call `rememberBase` before it creates each worktree. Without the saved start,
`finish` refuses to close an issue. A squash merge does not preserve the required ancestry.

## The prompts

Start your agent in the repo. Paste a file, or say "follow prompts/1-set-up-herdr-core.md". Go on when its checks pass.

| # | Prompt | What your agent builds |
|---|---|---|
| 1 | [Set up herdr-core](prompts/1-set-up-herdr-core.md) | Background agents, and an agent for each role |
| 2 | [Spec and grill your fleet](prompts/2-spec-and-grill-your-fleet.md) | A spec with your decisions, and the rules in `AGENTS.md` |
| 3 | [Build task tracking](prompts/3-build-task-tracking.md) | Repository-scoped GitHub Issues and backlog |
| 4 | [Connect the agents](prompts/4-connect-the-agents.md) | Pulses, questions, reports, worktrees and a watchdog |
| 5 | [Build the fleet view](prompts/5-build-the-fleet-view.md) | Connect live fleet events to the Herdr mods |
| 6 | [Build your first feature](prompts/6-build-your-first-feature.md) | Real work. From here you type one sentence: "I want ..." |
| 7 | [Show the fleet](prompts/7-show-the-fleet.md) | A demo: different agents build a small app together, ask you a question and recover from a crash |

## The skills

`.agents/skills/` has `fleet`, which runs the whole workflow with `spec-it`, `grill` and `plan`, plus copies of [`humanizer`](https://github.com/blader/humanizer) and
[`asd-ste100`](https://github.com/danyuchn/asd-ste100-skill) under their own MIT licenses.

## Good to know

- hc is not a sandbox. An agent can do what your account can do.
- Each agent uses your own plan or API credit. The planned scheduler will choose concurrency from capacity and task dependencies.
- herdr-core is a preview (0.x), so its commands can change.

## License

[MIT](LICENSE). The copied skills keep their own license files.
