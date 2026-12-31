# Herdr Factory panel

Open **Factory** in the bottom bar, press **Ctrl+Alt+F**, or run `bun fleet view`.
Drag the panel’s left edge to change its width from 300 to 600 pixels. Herdr remembers the width.
Use **Current** for the focused checkout or **All local** for local spaces and fleet worktrees.
Herdr's Spaces and Agents lists still handle navigation. All sections appear together, including individual checks.
Scroll down for longer lists. Hover over a shortened label to read it from start to finish.
The label moves left and returns to the beginning when you move the pointer away.

- **Questions** shows open questions and recent answers. Click an option to send it.
  The first option is the recommendation. Choose **Type an answer** for free text. **Focus** opens the existing agent.
  The bottom bar shows separate counts for questions reserved for you and watchdog incidents.
  Click either count to jump to its section. Answers from the lead stay visible for 24 hours and you can change them.
  If a terminal is blocked, resolve its dialog yourself. The watchdog retries the queued answer.
- **Quality & CI** shows task progress, reports, reviews, revisions and GitHub checks.
  Each task groups its progress bar, review and check results. Checks skipped after a failure show **Not run**.
  Click a live task to focus its terminal.
- **Issues & pull requests** groups the backlog and GitHub results by repository. **Schedules** shows workflow
  runs and the next scheduled time. **Commits** shows the eight latest local commits.
  Times use your computer’s time zone. Each workflow keeps its configured schedule.
- **Alerts & recovery** shows watchdog incidents, cleared alerts and restart attempts. Only the lead decides on recovery.
- **Agent usage** shows process metrics and token counts in one row per session.
  Quota bars and remaining percentages line up on the right. The clock shows the time until a quota resets.
  Hover over a quota to see the local reset time.
  Missing readings appear as unavailable. Refresh retries a failed request while preserving earlier data.

## Try the panel

Run `bun fleet view --demo` to try example questions without sending answers to a real agent.
With Questions focused, press Tab to cycle, 1–4 to choose or T to type. Enter focuses a live agent.
Escape or Q hides the panel when the question controls have focus. Use **Return to live data** or `bun fleet view` to exit the demo.
Use `bun fleet view --demo --once` for the text preview or `bun fleet view --once` for a live snapshot in a script.

## Install

Start Herdr once to install its built-in mods. From the repository root, run these commands
with Bun on your PATH. The installer backs up changed files under the Herdr home in
`factory-backups/`. It replaces the custom layout and installs two mods with a local Bun helper.

```sh
bun herdr/install.ts --profile
herdr-app do layout.switch --name custom
home_dir="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
herdr-app check "$home_dir/mods/factory-bar"
herdr-app check "$home_dir/mods/factory-panel"
herdr-app status
```

Use `--profile` to restore the saved settings, keyboard shortcuts and both Dank themes.
Omit it to preserve existing settings and merge only the Factory shortcut.
Install FiraCode Nerd Font Mono separately for the original text spacing.
Run the installer again after changing the helper, mods or tool locations. It bundles the shared fleet code
and saves tool paths only in the local Herdr profile. The bar subscribes to local fleet document changes through hc.
GitHub reads and resource sampling run separately so they do not delay local updates.

The panel reads local Git data, process metrics and Codex session metadata on Linux. It uses
`agy usage --json` for Antigravity quotas and the signed-in GitHub CLI for read-only project queries.
Check that the active layout is `custom` and the error list is empty.
Run `bun test herdr` for the panel tests. Run `bun herdr/trial.ts` on Linux with Python 3, Git, Bun and hc
to test event delivery and answer routing with five scripted terminals in a temporary profile.
Keep credentials, personal paths, session data and screenshots out of the repository.
