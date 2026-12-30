# Herdr Factory panel

Open **Factory** in the bottom bar or press **Ctrl+Alt+F**. Expand one section at a time.
Agent usage shows session metrics and shared quota countdowns where the provider supplies a reset time.
Commits shows the eight latest local commits. Use Current or All local to select a project scope.
The panel uses Herdr's native Spaces and Agents lists. Recovery history depends on the Step 4 watchdog.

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
Run the installer again if tool locations change. It saves paths only in the local Herdr profile.

The panel reads local Git data, process metrics and Codex session metadata on Linux. It uses
`agy usage --json` for Antigravity quotas and the signed-in GitHub CLI for read-only project queries.
Check that the active layout is `custom` and the error list is empty.
Run `bun test herdr` to test the quota display and commit reader.
Keep credentials, personal paths, session data and screenshots out of the repository.
