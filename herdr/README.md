# Restore the Herdr workspace

This snapshot uses Herdr app 0.1.21 and the built-in tabs, Spaces, Agents, Files and Changes.
It includes both Dank themes, the custom layout, key bindings and settings.
The configured font is FiraCode Nerd Font Mono. Install it separately to match the original text spacing.

Run Herdr once so it installs its built-in mods. With the window open, run these commands
from the repository root in Bash or Zsh. Use a fresh profile or back up your own files first.
The copy replaces the five named files, including your keyboard shortcuts and settings.

```sh
home_dir="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mkdir -p "$home_dir/themes" "$home_dir/layouts"
cp herdr/themes/dank-theme.json herdr/themes/dank-theme-dark.json "$home_dir/themes/"
cp herdr/layouts/custom.json "$home_dir/layouts/"
cp herdr/keys.json herdr/settings.json "$home_dir/"
herdr-app do layout.switch --name custom
herdr-app check "$home_dir/mods/sheet-tabs"
herdr-app status
```

Check that the current layout is `custom`, the error list is empty and the sidebar shows Spaces and Agents.
The snapshot uses the standard tab bar without Agent Diagram. It leaves existing third-party mods installed.
The factory panels will be added in Step 5.

Keep the snapshot limited to portable files. Exclude machine connections, paths to projects,
terminal history, credentials, usage data, screenshots and Herdr's generated state.
