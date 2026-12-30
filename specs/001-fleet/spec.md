# Home software factory

I want one software factory for my repositories. Herdr already shows spaces and agents.
Its mods should tell me which work needs attention, what passed and how much capacity remains.

## Requirements

- FR-001. Show each unassigned task as ready, waiting with its dependencies, or held with its reason.
- FR-002. Use GitHub Issues as the only task tracker. Read the backlog, dependencies and holds from issues without a local `tasks.md`.
- FR-003. Mark a task complete only after its branch adds work and merges into the feature branch.
- FR-004. For approved feature work, builders commit their tasks. The lead automatically merges reviewed, passing tasks into the feature branch.
- FR-005. Give each builder a separate working copy for one task.
- FR-006. The orchestrator decides how many builders run at once. Apply no fixed global or per-project cap.
  Prioritize parallel work across repositories whenever independent tasks are ready and resources are available.
- FR-007. Within the approved spec, the lead decides implementation details, code structure, library choices, fixes and refactoring.
  The lead resolves technical disagreements and records its decisions so I can review and override them.
- FR-008. Hold tasks and answers while a terminal dialog needs input, such as a folder trust prompt.
- FR-009. Alert the lead once per crash or stall. A working agent stalls after 15 minutes without a status or progress change.
  Exclude agents waiting for an answer or a busy child.
- FR-010. Show each local task progress event in Herdr in less than one second.
- FR-011. Build the dashboard as native Herdr mods. Reuse Spaces and Agents for active repositories and live agent activity.
- FR-012. Let me answer a question in Herdr and focus the agent's existing terminal.
- FR-013. Keep the last known data visible and mark it stale when a connection drops.
- FR-014. Deliver a queued answer to the agent that asked the question once its terminal is ready.
- FR-015. Identify each task by its repository and issue number so that two projects can both have an issue #12.
- FR-016. Read and update issues in the repository that owns the work. Use `Kepard/software-factory` only for factory work.
- FR-017. Never copy a private project's issue details into the public factory repository.
- FR-018. Show cross-project issues, pull requests and CI results in Herdr. Include the repository and issue or PR number.
- FR-019. The lead automatically merges the completed feature into `main` after independent review and required tests pass on the combined change.
- FR-020. Block a merge if required evidence is missing, failed, or stale. Recheck changes made after review or testing.
- FR-021. Before merging into `main`, require independent review and all applicable baseline checks.
  These include unit, integration, end-to-end and regression tests, type checking, linting, security checks and build verification.
- FR-022. Builders add tests for new behavior. After a failure, fix the cause and rerun the required checks.
- FR-023. Apply each project's additional requirements alongside the baseline. Agents must not weaken checks to pass a build.
- FR-024. Only I can approve changes to product requirements, major architecture, security or privacy policy, new costs,
  destructive actions, data deletion and production deployments. The lead must leave questions marked for me unanswered.
- FR-025. When I supply a spec, the lead and critic review it before task planning. Preserve my requirements and flag gaps,
  contradictions and acceptance criteria that cannot be tested.
- FR-026. Ask me one unresolved question at a time with a recommendation. Record my answers in the spec before planning affected tasks.
- FR-027. Reassess ready work as capacity or dependencies change. Keep conflicting edits and dependent tasks in sequence
  while unrelated work continues.
- FR-028. Support Codex and Antigravity through interchangeable adapters. Adding a harness must leave orchestration and mod logic unchanged.
- FR-029. Show host CPU, memory and disk usage. Show each agent's attributable resource and model usage with its harness name.
  Label shared quotas and reset times separately. Show “unavailable” for missing or unverified readings.
- FR-030. Show test results, reviewer findings and required checks for each change. Identify what blocks a merge.
- FR-031. Show watchdog alerts, recovery attempts and outcomes. Only the lead decides whether to restart work.
- FR-032. Show cron schedules, next runs and previous results when available. Distinguish missing data from an empty schedule.
- FR-033. Show historical activity by project, including completed issues, merges, failed checks and recoveries.
- FR-034. Restore the custom layout, key bindings, themes, settings and future factory mods from the repo without private session data.
- FR-035. Keep the default Herdr view compact. Show details only when I request them.
- FR-036. Let me ask about the orchestrator's current work in a separate chat. Keep its questions and replies out of the main conversation.

## Out of scope

Production deployment, pushing branches during factory setup, changing the starter author's repository and a second live terminal dashboard.

## Decisions

- D-001. Keep Codex as the initial default for all four roles because it passed the launch test.
  The lead coordinates work, builders implement tasks, and reviewers and critics require read-only access with any harness.
- D-002. Use GitHub Issues as the only task tracker. Separate Markdown task lists would need to stay in sync.
- D-003. Run one shared factory from `Kepard/software-factory`, which can stay public.
  Keep issues with each project's code so they share its access rules and history. A central issue list would mix projects.
- D-004. Automate commits and both merge stages for future feature work. Use independent review and tests to avoid manual sign-off.
  The user retains control of production deployments. Existing approval rules still apply during setup.
- D-005. Use a shared testing baseline that each project can extend. This keeps automatic merges consistent across projects
  without leaving test selection to the lead or imposing one coverage target on every repository.
- D-006. Delegate routine engineering decisions to the lead. Keep product and high-impact decisions with me so routine questions do not interrupt work.
- D-007. Accept my own specs as well as requests for a draft. Challenge assumptions in the supplied spec instead of starting over.
- D-008. Replace the starter's three-builder limit with automatic scheduling. Fixed limits can delay independent work.
  The orchestrator may use available capacity without asking me to choose a builder count. New costs still require my approval.
- D-009. Use Herdr mods in Step 5. The built-in UI already covers navigation and live agents. Retire Agent Diagram.
  This checkout currently has no CI workflows or scheduled workflows.
- D-010. Separate harness-specific launch, permissions, status and usage handling from the shared factory and UI.
  Start with Codex and Antigravity (`agy`) so projects can switch tools without changing workflows.
- D-011. Version portable Herdr files in `herdr/`. Keep runtime state local so the public repository can reproduce the UI safely.
- D-012. Bring the Herdr interface forward before Step 3. Use a separate context for side questions so the main task can continue uninterrupted.

## Open

Nothing.

## Done when

- `bun run --cwd fleet check` passes. `bun fleet backlog` shows ready, waiting and held issues without a task file.
- The dashboard distinguishes two projects' issues with the same number. Finishing one leaves the other unchanged.
- A test with a private project sends no issue data to the public factory repository.
- A trial run in a temporary copy goes from assignment through a question, review, merge and completion.
- Given a spec with conflicting requirements, the agents ask me to resolve the conflict before planning the affected work.
- The lead can record a library choice but cannot approve a paid service or answer a question reserved for me.
- An empty branch or failed merge leaves the task open. An agent waiting for my answer triggers no stall alert.
- In a temporary repo, a reviewed feature with passing checks reaches `main` without a prompt. Failed, missing or outdated checks leave `main` unchanged.
- A failing project-specific check blocks a merge even when the baseline passes. Passing extra checks cannot excuse a baseline failure.
- With capacity for five builders, start four independent tasks in one project and a fifth in another concurrently.
  A dependent task and a conflicting edit wait until their blockers clear.
- With all builders active, each update appears within the FR-010 limit.
- In Herdr I can answer a question and focus the right terminal. The native lists appear only once.
- With both harnesses active, session metrics stay separate. Missing usage never appears as zero or another agent's quota.
- Run the same task with a test adapter without changing any mod. Verify each factory mod with `herdr-app check` and a live render.
- Restoring the saved files reproduces the layout without Agent Diagram. Check empty CI and cron views as well as populated examples.
- Ask a side question during work and verify the main session receives no messages or keystrokes.
