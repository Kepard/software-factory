import {
  buildProgress,
  demo,
  meterPercent,
  quotaLabel,
  refreshIntervals,
  relativeTime,
  retainGroups,
  sessionStats,
  statusTone,
  taskMeta,
} from "./model.js";
import { countdown, localStamp } from "./countdown.js";
import { div, View, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  focused,
  layout,
  nextCommand,
  panes,
  readTextFile,
  run,
  spaces,
  terminals,
  theme,
  window,
} from "herdr";

const tabs = [
  ["build", "Build", "layers"],
  ["quotas", "Quotas", "clock"],
  ["repo", "Repo", "git-branch"],
];

const icon = (name, size = 13) =>
  svg("mods/workspace-chrome/" + name + ".svg")
    .size(size)
    .flex_none();

function dock(node = layout()) {
  if (node?.id === "factory-dock") return node;
  for (const child of node?.children ?? []) {
    const found = dock(child);
    if (found) return found;
  }
}

function shown() {
  const panel = dock();
  return Boolean(panel && !panel.hidden);
}

function visible() {
  return window()?.visible !== false && shown();
}

function meter(value, color, track, height = 3) {
  return div()
    .h(height)
    .rounded(99)
    .bg(track)
    .overflow_hidden()
    .child(div().h_full().w(`${meterPercent(value)}%`).rounded(99).bg(color));
}

// Matches Herdr's native "Needs you" badge geometry (agents/main.js).
function badge(text, color) {
  return div()
    .flex_none()
    .px(6)
    .h(18)
    .rounded(5)
    .bg(color + "26")
    .text_size(10.5)
    .font_semibold()
    .whitespace_nowrap()
    .text_color(color)
    .flex()
    .items_center()
    .child(text);
}

// Native Herdr status glyphs: spinner for working, check for done, compact badge for alerts.
function taskStatus(t, status) {
  const tone = t[statusTone(status)] || t.muted;
  if (status === "Building" || status === "In review") {
    return h_flex()
      .flex_none()
      .gap(5)
      .items_center()
      .child(icon("spinner", 11).text_color(t.working).spin(900))
      .child(div().text_size(11).text_color(t.working).whitespace_nowrap().child(status));
  }
  if (status === "Finished" || status === "Merged" || status === "Checks passed" || status === "Approved") {
    return h_flex()
      .flex_none()
      .gap(4)
      .items_center()
      .child(icon("check", 11).text_color(t.done))
      .child(div().text_size(11).text_color(t.done).whitespace_nowrap().child(status));
  }
  return badge(status, tone);
}

function context(all) {
  const allSpaces = spaces();
  const active = allSpaces.find((s) => s.active);
  const local = allSpaces.filter((s) => !s.machine && (all || s.active));
  const localTabs = new Set(local.flatMap((s) => s.tabs.map((t) => t.id)));
  const folders = panes().filter((p) => localTabs.has(p.tab));
  const focusCwd = focused()?.cwd;
  const cwd = active && !active.machine ? active.folder || focusCwd : "";
  const children = all
    ? terminals().filter((t) => t.state === "live" && t.labels?.fleet && !t.address.includes("/"))
    : [];
  const roots = [
    ...new Set(
      [
        focusCwd,
        ...local.map((s) => s.folder),
        ...folders.map((p) => p.cwd),
        ...children.map((t) => t.cwd),
      ].filter(Boolean),
    ),
  ];
  return { cwd: cwd || appHome(), roots, key: JSON.stringify([active?.id, roots, all]) };
}

function sessions() {
  const paneByTerm = new Map(panes().map((p) => [p.terminal, p]));
  const agentByAddr = new Map(agents().map((a) => [a.address, a]));
  const data = [];
  for (const t of terminals()) {
    if (t.address.includes("/") || t.state === "finished") continue;
    const agent = agentByAddr.get(t.address);
    const app = t.labels?.agent || agent?.app || t.report?.app || t.program?.key;
    if (!(agent || t.labels?.agent || t.program?.agent)) continue;
    const pane = paneByTerm.get(t.address);
    data.push({
      id: t.address,
      name: t.name,
      pid: t.pid,
      app: app || "agent",
      cwd: pane?.cwd || t.cwd || "",
      state: t.status,
    });
  }
  return data;
}

function focusTerminal(address) {
  if (!address) return;
  run(agents().some((a) => a.address === address) ? "agent.focus" : "terminal.peek", { terminal: address });
}

export default class FactoryPanel extends View {
  init(_, cx) {
    this.tab = "build";
    this.all = false;
    this.demo = false;
    this.cache = {};
    this.live = {};
    this.liveSig = {};
    this.busy = new Set();
    this.acting = null;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    if (checking()) return;

    cx.spawn(async (cx) => {
      for (;;) {
        const action = await nextCommand();
        if (action === "demo") {
          this.demo = true;
          this.sample = demo();
          this.tab = "build";
        } else if (action === "live") {
          this.demo = false;
          this.last = null;
        } else if (action === "changed") {
          this.stale = false;
          this.needsSync = true;
        } else if (action === "offline") {
          this.stale = true;
        } else if (action === "build" || action === "quotas" || action === "repo") {
          this.tab = action;
          this.scroll.scroll_to_item(0);
        }
        cx.notify();
      }
    });

    // Only trigger due background fetches; each fetch notifies only if data changed.
    cx.timer.every(5000, (cx) => {
      if (!visible() || this.demo) return;
      this.refresh(cx, false);
      if (this.stale) this.sync(cx);
    });

    // Update relative timestamps & countdowns calmly without touching subprocesses.
    cx.timer.every(30000, (cx) => {
      if (!visible()) return;
      if (this.tab === "quotas" || this.demo || this.hasActiveTimers) cx.notify();
    });
  }

  async bridge(action, payload) {
    if (!this.bun) this.bun = JSON.parse(await readTextFile(appHome() + "/factory/local.json")).bun;
    const result = await exec(this.bun, [appHome() + "/factory/bridge.ts", action, JSON.stringify(payload)], {
      cwd: appHome(),
      timeout: 25000,
    });
    if (result.code !== 0) throw Error(result.stderr || "Factory helper failed.");
    return JSON.parse(result.stdout);
  }

  runAction(cx, key, action, payload) {
    if (this.demo || this.acting || !payload.root) return;
    this.acting = key;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.bridge(action, payload);
        this.needsSync = true;
      } catch {
        this.stale = true;
      } finally {
        this.acting = null;
        cx.notify();
      }
    });
  }

  sync(cx) {
    const ctx = context(this.all);
    const id = "live:" + ctx.key;
    if (this.busy.has(id)) return;
    this.busy.add(id);
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        const next = await this.bridge("live", { roots: ctx.roots });
        const sig = JSON.stringify(next);
        if (sig !== this.liveSig[ctx.key] || this.stale) {
          this.live[ctx.key] = next;
          this.liveSig[ctx.key] = sig;
          this.stale = false;
          changed = true;
        }
      } catch {
        if (!this.stale) {
          this.stale = true;
          changed = true;
        }
      } finally {
        this.busy.delete(id);
        if (changed) cx.notify();
      }
    });
  }

  refresh(cx, force) {
    const ctx = context(this.all);
    const wanted =
      this.tab === "build"
        ? ["resources", "github"]
        : this.tab === "quotas"
          ? ["resources", "usage"]
          : ["resources", "quality", "github", "commits", "cron"];
    const now = Date.now();
    const due = wanted.filter((section) => {
      const key = ctx.key + section;
      if (this.busy.has(key)) return false;
      const slot = this.cache[key];
      return force || !slot || now - slot.at >= refreshIntervals[section];
    });
    if (!due.length) return;

    for (const section of due) this.busy.add(ctx.key + section);
    const liveAgents = due.includes("usage") ? sessions() : [];
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        const results = await this.bridge("collect-batch", {
          cwd: ctx.cwd,
          roots: ctx.roots,
          sections: due,
          agents: liveAgents,
        });
        const at = Date.now();
        for (const section of due) {
          const key = ctx.key + section;
          const slot = this.cache[key];
          const res = results[section];
          if (!res || res.error) {
            if (!slot?.error) changed = true;
            this.cache[key] = { at, data: slot?.data, sig: slot?.sig, error: true };
            continue;
          }
          const data = section === "resources" ? res.data : retainGroups(res.data, slot?.data);
          const sig = JSON.stringify(data);
          if (sig !== slot?.sig || slot?.error) changed = true;
          this.cache[key] = { at, data, sig, error: false };
        }
      } catch {
        const at = Date.now();
        for (const section of due) {
          const key = ctx.key + section;
          const slot = this.cache[key];
          if (!slot?.error) changed = true;
          this.cache[key] = { at, data: slot?.data, sig: slot?.sig, error: true };
        }
      } finally {
        for (const section of due) this.busy.delete(ctx.key + section);
        if (changed) cx.notify();
      }
    });
  }

  header(t) {
    const head = h_flex()
      .h(40)
      .flex_none()
      .items_center()
      .px(12)
      .gap(4)
      .child(div().flex_1().text_size(12).font_medium().text_color(t.dim).child("Factory"));

    if (this.demo) {
      head.child(
        div()
          .id("exit-demo")
          .h(22)
          .px(7)
          .rounded(6)
          .flex()
          .items_center()
          .cursor_pointer()
          .text_size(11)
          .font_medium()
          .text_color(t.accent)
          .bg(t.selected)
          .on_click(() => run("factory-panel.live"))
          .child("Demo · Live"),
      );
    } else {
      for (const [all, label] of [
        [false, "Current"],
        [true, "All"],
      ]) {
        const active = this.all === all;
        head.child(
          div()
            .id("scope-" + label)
            .h(22)
            .px(7)
            .rounded(6)
            .flex()
            .items_center()
            .cursor_pointer()
            .text_size(11)
            .text_color(active ? t.foreground : t.dim)
            .when(active, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_, cx) => {
              if (active) return;
              this.all = all;
              this.last = null;
              cx.notify();
            })
            .child(label),
        );
      }
    }

    return head
      .child(
        div()
          .id("refresh")
          .h(22)
          .px(6)
          .rounded(6)
          .flex()
          .items_center()
          .cursor_pointer()
          .text_size(11)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_, cx) => {
            this.refresh(cx, true);
            this.sync(cx);
          })
          .child("Refresh"),
      )
      .child(
        div()
          .id("close")
          .size(22)
          .rounded(6)
          .flex()
          .items_center()
          .justify_center()
          .cursor_pointer()
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close Factory")
          .on_click(() => run("layout.hide", { id: "factory-dock" }))
          .child(icon("x", 12)),
      );
  }

  resourcesBar(t, resource) {
    const bar = h_flex()
      .flex_none()
      .mx(8)
      .my(8)
      .px(10)
      .h(40)
      .gap(14)
      .items_center()
      .rounded(8)
      .bg(t.surface);
    for (const [i, label] of ["CPU", "RAM", "Disk"].entries()) {
      const [, value, note] = resource?.data?.[i] || [];
      const color = resource?.error ? t.dim : meterPercent(value) >= 90 ? t.blocked : t.accent;
      bar.child(
        v_flex()
          .flex_1()
          .gap(4)
          .when(!!note, (el) => el.tooltip(note))
          .child(
            h_flex()
              .items_center()
              .text_size(11)
              .child(div().flex_1().text_color(t.dim).child(label))
              .child(div().font_medium().text_color(t.foreground).child(value || "—")),
          )
          .child(meter(value, color, t.border, 3)),
      );
    }
    return bar;
  }

  attentionBanner(t, projects) {
    const items = [];
    if (this.stale) items.push({ label: "Fleet offline", detail: "Showing last update", tone: "blocked" });
    for (const p of projects) {
      for (const a of p.attention || []) items.push({ ...a, root: p.root });
    }
    if (!items.length) return null;

    const box = v_flex().flex_none().mx(8).mt(6).gap(4);
    for (const [i, item] of items.entries()) {
      const color = item.tone === "error" ? t.ansi1 : t.blocked;
      box.child(
        h_flex()
          .id("attn-" + i)
          .px(9)
          .py(6)
          .gap(7)
          .rounded(8)
          .items_center()
          .bg(color + "18")
          .when(!!item.address, (el) =>
            el
              .cursor_pointer()
              .hover((s) => s.bg(color + "26"))
              .tooltip("Open terminal " + item.address)
              .on_click(() => focusTerminal(item.address)),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(1)
              .child(div().font_semibold().text_size(11.5).text_color(color).truncate().child(item.label))
              .child(div().text_size(11).text_color(t.muted).truncate().child(item.detail)),
          )
          .when(!!item.address, (el) =>
            el.child(
              h_flex()
                .flex_none()
                .gap(2)
                .items_center()
                .text_size(10.5)
                .text_color(t.dim)
                .child("Open")
                .child(icon("chevron-right", 11)),
            ),
          ),
      );
    }
    return box;
  }

  tabBar(t) {
    const bar = h_flex()
      .flex_none()
      .mx(8)
      .p(3)
      .gap(3)
      .rounded(8)
      .bg(t.surface);
    for (const [id, label, glyph] of tabs) {
      const active = this.tab === id;
      bar.child(
        h_flex()
          .id("tab-" + id)
          .flex_1()
          .h(26)
          .gap(5)
          .rounded(6)
          .items_center()
          .justify_center()
          .cursor_pointer()
          .text_size(11.8)
          .font_medium()
          .text_color(active ? t.foreground : t.dim)
          .when(active, (el) => el.bg(t.selected))
          .hover((s) => (active ? s : s.bg(t.hover).text_color(t.foreground)))
          .on_click((_, cx) => {
            if (active) return;
            this.tab = id;
            this.scroll.scroll_to_item(0);
            cx.notify();
          })
          .child(icon(glyph, 12).text_color(active ? t.foreground : t.dim))
          .child(label),
      );
    }
    return bar;
  }

  sectionTitle(t, title, note = "") {
    return h_flex()
      .px(6)
      .pt(10)
      .pb(4)
      .gap(6)
      .items_center()
      .text_size(11)
      .font_medium()
      .child(div().text_color(t.dim).child(title))
      .when(!!note, (el) => el.child(div().text_color(t.dim).child(note)));
  }

  renderBuild(t, body, projects, githubSlot) {
    const jobs = projects.flatMap((p) => p.jobs.map((j) => ({ ...j, repo: p.repo, root: p.root })));
    const readyRows = (githubSlot?.data || [])
      .filter((g) => g.title.endsWith(" · Backlog"))
      .flatMap((g) => g.rows.filter((r) => r[1] === "ready"));
    const progress = buildProgress(projects, readyRows.length);

    if (progress) {
      const summary = [
        progress.active ? `${progress.active} active` : "",
        progress.ready ? `${progress.ready} ready` : "",
        !progress.active && !progress.ready && progress.done ? "All tasks merged" : "",
      ]
        .filter(Boolean)
        .join(" · ");

      body.child(
        v_flex()
          .mt(8)
          .p(9)
          .gap(6)
          .rounded(8)
          .bg(t.surface)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(icon("branch", 12).text_color(t.accent))
              .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().child(progress.branch))
              .child(
                div()
                  .flex_none()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(`${progress.done}/${progress.total} done`),
              )
              .when(progress.active > 0, (el) =>
                el.child(
                  h_flex()
                    .id("stop-fleet")
                    .h(20)
                    .px(6)
                    .gap(4)
                    .rounded(5)
                    .items_center()
                    .cursor_pointer()
                    .text_size(10.5)
                    .text_color(t.dim)
                    .hover((s) => s.bg(t.ansi1 + "26").text_color(t.ansi1))
                    .tooltip("Stop live fleet terminals (bun fleet down)")
                    .on_click((_, cx) => this.runAction(cx, "down", "down", { root: progress.root }))
                    .child(icon("square", 9))
                    .child(this.acting === "down" ? "Stopping…" : "Stop"),
                ),
              ),
          )
          .child(meter(progress.percent, t.done, t.border, 3))
          .when(!!summary, (el) => el.child(div().text_size(11).text_color(t.dim).child(summary))),
      );
    }

    body.child(this.sectionTitle(t, "Tasks", jobs.length ? String(jobs.length) : ""));

    if (!jobs.length) {
      body.child(
        div()
          .px(10)
          .py(11)
          .rounded(8)
          .bg(t.surface)
          .text_size(12)
          .text_color(t.dim)
          .child("No active tasks. Run bun fleet up specs/<name> to start a build."),
      );
    } else {
      for (const [i, job] of jobs.entries()) {
        const tone = t[statusTone(job.status)] || t.muted;
        const finished = job.status === "Finished" || job.status === "Merged";
        const card = v_flex()
          .id("job-" + i)
          .p(9)
          .mb(5)
          .gap(4)
          .rounded(8)
          .bg(t.surface)
          .when(!!job.address, (el) =>
            el
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip("Open terminal " + job.address)
              .on_click(() => focusTerminal(job.address)),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(12.5)
                  .font_medium()
                  .text_color(finished ? t.muted : t.foreground)
                  .child(job.title ? `${job.id} · ${job.title}` : `${job.id} · ${job.issue}`),
              )
              .child(taskStatus(t, job.status)),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(taskMeta(job)))
              .when(job.status === "Review parked", (el) =>
                el.child(
                  div()
                    .id("resume-job-" + i)
                    .h(19)
                    .px(6)
                    .rounded(5)
                    .flex()
                    .items_center()
                    .cursor_pointer()
                    .text_size(10.5)
                    .font_semibold()
                    .text_color(t.blocked)
                    .bg(t.blocked + "26")
                    .hover((s) => s.bg(t.blocked + "3d"))
                    .tooltip("Clear parked hold for " + job.id)
                    .on_click((e, cx) => {
                      e.stop_propagation();
                      this.runAction(cx, "resume:" + job.id, "resume", { root: job.root, id: job.id });
                    })
                    .child(this.acting === "resume:" + job.id ? "…" : "Resume"),
                ),
              ),
          );

        if (job.summary) {
          card.child(
            div()
              .text_size(11)
              .text_color(tone)
              .truncate()
              .tooltip(job.summary)
              .child(job.summary),
          );
        }

        if (job.checks?.length) {
          const row = h_flex().pt(2).gap(5).flex_wrap();
          for (const c of job.checks) {
            const cColor = c.passed ? t.done : t.ansi1;
            row.child(badge((c.passed ? "✓ " : "✗ ") + c.name, cColor));
          }
          card.child(row);
        }
        body.child(card);
      }
    }

    if (readyRows.length) {
      body.child(this.sectionTitle(t, "Ready", String(readyRows.length)));
      for (const [i, row] of readyRows.entries()) {
        const [title, , note] = row;
        const id = note?.split(" · ")[1] || "";
        body.child(
          h_flex()
            .id("ready-" + i)
            .h(28)
            .px(8)
            .gap(8)
            .rounded(8)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .child(div().size(7).rounded(4).border(1.5).border_color(t.dim).flex_none())
            .child(div().text_size(11).text_color(t.accent).flex_none().child(id))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(title)),
        );
      }
    }

    const events = projects
      .flatMap((p) => p.events || [])
      .sort((a, b) => b.at - a.at)
      .slice(0, 5);
    if (events.length) {
      body.child(this.sectionTitle(t, "Recent", String(events.length)));
      for (const [i, ev] of events.entries()) {
        body.child(
          h_flex()
            .id("ev-" + i)
            .h(24)
            .px(6)
            .gap(8)
            .rounded(6)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .tooltip(ev.text)
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(ev.text))
            .child(
              div()
                .flex_none()
                .text_size(10.5)
                .text_color(t.dim)
                .whitespace_nowrap()
                .child(relativeTime(ev.at)),
            ),
        );
      }
    }
  }

  renderQuotas(t, body, slot) {
    if (!slot) {
      body.child(div().p(10).text_size(12).text_color(t.dim).child("Loading quotas…"));
      return;
    }
    const groups = slot.data || [];
    const quotas = groups.filter((g) => g.title !== "Sessions");
    const sessions = groups.find((g) => g.title === "Sessions");

    body.child(this.sectionTitle(t, "Shared quotas"));
    for (const [gi, g] of quotas.entries()) {
      const name = g.title.replace(" · shared quota", "");
      if (g.error || !g.rows.length) {
        body.child(div().px(8).py(4).text_size(12).text_color(t.dim).child(name + " · Unavailable"));
        continue;
      }
      for (const [ri, row] of g.rows.entries()) {
        const [label, value, note, reset] = row;
        if (!value) {
          body.child(div().px(8).py(4).text_size(12).text_color(t.dim).child(name + " · " + label));
          continue;
        }
        const time = countdown(reset).replace(/^Resets in /, "");
        const text = quotaLabel(name, label, note);
        const low = meterPercent(value) < 15;
        body.child(
          h_flex()
            .id(`quota-${gi}-${ri}`)
            .h(28)
            .px(8)
            .gap(8)
            .rounded(8)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .when(!!time, (el) => el.tooltip(text + " · Reset " + localStamp(reset)))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(text))
            .when(!!time, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(time)))
            .child(meter(value, low ? t.blocked : t.accent, t.border, 3).w(44).flex_none())
            .child(
              div()
                .flex_none()
                .w(58)
                .whitespace_nowrap()
                .text_right()
                .text_size(11.8)
                .text_color(low ? t.blocked : t.foreground)
                .child(value),
            ),
        );
      }
    }

    body.child(this.sectionTitle(t, "Active sessions", sessions?.rows.length ? String(sessions.rows.length) : ""));
    if (!sessions?.rows.length) {
      body.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("No active agent sessions."));
    } else {
      for (const [i, [label, value, note]] of sessions.rows.entries()) {
        body.child(
          h_flex()
            .id("sess-" + i)
            .h(28)
            .px(8)
            .gap(8)
            .rounded(8)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(label))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(sessionStats(value, note))),
        );
      }
    }
  }

  renderSimpleGroup(t, body, id, title, rows, opts = {}) {
    if (!rows.length) return;
    body.child(this.sectionTitle(t, title, String(rows.length)));
    for (const [i, row] of rows.entries()) {
      const [label, value, note] = row;
      const tone = t[statusTone(value || "")] || t.muted;
      body.child(
        h_flex()
          .id(`${id}-${i}`)
          .h(26)
          .px(8)
          .gap(8)
          .rounded(8)
          .items_center()
          .hover((s) => s.bg(t.hover))
          .tooltip([label, value, note].filter(Boolean).join(" · "))
          .when(opts.prefix, (el) =>
            el
              .child(div().flex_none().text_size(11).text_color(opts.prefixColor || t.dim).child(value || "")),
          )
          .child(div().flex_1().min_w(0).truncate().text_size(12).child(label))
          .when(!opts.prefix && !!value, (el) =>
            el.child(opts.badge ? badge(value, tone) : div().flex_none().text_size(11).text_color(tone).child(value)),
          )
          .when(opts.prefix && !!note, (el) =>
            el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(note)),
          ),
      );
    }
  }

  renderRepo(t, body, qualitySlot, githubSlot, commitsSlot, cronSlot) {
    const prs = (githubSlot?.data || []).filter((g) => g.title.endsWith(" · Open PRs")).flatMap((g) => g.rows);
    const ci = (qualitySlot?.data || []).filter((g) => g.title.endsWith(" · CI runs")).flatMap((g) => g.rows);
    const issues = (githubSlot?.data || []).filter((g) => g.title.endsWith(" · Open issues")).flatMap((g) => g.rows);
    const commits = (commitsSlot?.data || []).flatMap((g) => g.rows);
    const cron = (cronSlot?.data || []).filter((g) => g.title.endsWith(" · Schedules")).flatMap((g) => g.rows);

    this.renderSimpleGroup(t, body, "pr", "Open pull requests", prs, { prefix: true, prefixColor: t.accent });
    this.renderSimpleGroup(t, body, "ci", "CI runs", ci, { badge: true });
    this.renderSimpleGroup(t, body, "issue", "Open issues", issues, { prefix: true, prefixColor: t.accent });
    this.renderSimpleGroup(t, body, "commit", "Recent commits", commits, { prefix: true, prefixColor: t.dim });
    this.renderSimpleGroup(t, body, "cron", "Schedules", cron);

    if (!prs.length && !ci.length && !issues.length && !commits.length && !cron.length) {
      body.child(div().p(10).text_size(12).text_color(t.dim).child("Loading repository data…"));
    }
  }

  render(cx) {
    const t = theme();
    const ctx = context(this.all);
    if (!shown()) this.last = null;

    const projects = this.demo ? this.sample || demo() : this.live[ctx.key] || [];
    this.hasActiveTimers = projects.some((p) => p.jobs?.length || p.events?.length);
    const viewKey = ctx.key + "|" + this.tab;
    if (!checking() && shown()) {
      if (viewKey !== this.last) {
        this.last = viewKey;
        this.refresh(cx, false);
        if (!this.stale) this.sync(cx);
      } else if (this.needsSync) {
        this.needsSync = false;
        this.sync(cx);
      }
    }

    const slot = (id) => this.cache[ctx.key + id];
    const body = v_flex()
      .id("factory-list")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .mode("hover")
      .track_scroll(this.scroll)
      .px(8)
      .pb(10);

    if (this.tab === "build") this.renderBuild(t, body, projects, slot("github"));
    else if (this.tab === "quotas") this.renderQuotas(t, body, slot("usage"));
    else this.renderRepo(t, body, slot("quality"), slot("github"), slot("commits"), slot("cron"));

    const banner = this.attentionBanner(t, projects);
    return v_flex()
      .id("factory-panel")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (!this.handle.is_focused() || e.is_held) return;
        if (e.keystroke === "escape" || e.keystroke === "q") {
          cx.stop_propagation();
          run("layout.hide", { id: "factory-dock" });
        }
      })
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .border_l(1)
      .border_color(t.border)
      .text_size(13)
      .text_color(t.foreground)
      .bg(t.chrome)
      .child(this.header(t))
      .when(!!banner, (el) => el.child(banner))
      .child(this.tabBar(t))
      .child(body)
      .child(this.resourcesBar(t, slot("resources")));
  }
}
