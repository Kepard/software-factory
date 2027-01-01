# Herdr Factory panel

Open **Factory** in the bottom bar, press **Ctrl+Alt+F**, or run `bun fleet view`.
Drag the panel’s left edge to change its width from 300 to 600 pixels. Herdr remembers the width.
Use **Current** for the active space or **All** for all local spaces.
Herdr's built-in **Spaces** and **Agents** sidebars handle navigation and live worker status.

- **Build** *(default)* shows the active feature progress bar (with a **Stop** action while tasks are running), task cards with live status, checks, and an inline **Resume** button for parked reviews, ready backlog items, and a compact **Recent** activity list. Click a task card to jump to its terminal.
- **Quotas** shows Codex and Antigravity shared quota meters with reset countdowns, plus local active agent sessions.
- **Repo** shows open pull requests, CI runs, open issues, recent commits, and cron schedules (empty sections stay hidden).
- The **CPU / RAM / Disk** strip stays pinned at the bottom of the panel. A top alert banner appears only for blocked/errored terminals or if the fleet disconnects.
- **Factory bar** toggles the panel, surfaces fleet alerts and blocked agents, plays the attention sound when `factory.attention` is set on the lead, and adopts live remote fleet terminals automatically.

## Try the panel

Run `bun fleet view --demo` to preview the **Build** tab with sample tasks, checks, and recent events.
Click **Demo · Live** or run `bun fleet view` to return to live data.
Use `bun fleet view --demo --once` for a text preview or `bun fleet view --once` for a live CLI snapshot.

## Install

Start Herdr once to initialize its home directory, then run the installer from the repository root:

```sh
bun herdr/install.ts --profile
herdr-app do layout.switch --name custom
home_dir="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
herdr-app check "$home_dir/mods/factory-bar"
herdr-app check "$home_dir/mods/factory-panel"
herdr-app status
```

Use `--profile` to restore saved settings, shortcuts, and themes; omit it to update only the Factory mods, bundled helper, layout, and `Ctrl+Alt+F` shortcut. The installer backs up replaced files under `factory-backups/`.

Run `bun test herdr` for unit and offline GPUI mod checks, and `bun herdr/trial.ts` to test live `hc doc` subscriptions in an isolated temporary profile.
