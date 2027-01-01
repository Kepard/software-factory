import {
  demo,
  retainGroups,
  taskMeta,
  meterPercent,
  statusTone,
  refreshIntervals,
  sessionStats,
  quotaLabel,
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
  ["build", "Build"],
  ["quotas", "Quotas"],
  ["repo", "Repo"],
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

function visible() {
  const panel = dock();
  return window()?.visible !== false && panel && !panel.hidden;
}

function meter(value, color, track) {
  return div()
    .h(4)
    .rounded(99)
    .bg(track)
    .overflow_hidden()
    .child(div().h_full().w(`${meterPercent(value)}%`).rounded(99).bg(color));
}

function pill(text, color) {
  return div()
    .px(6)
    .py(1)
    .rounded(99)
    .flex_none()
    .text_size(11)
    .whitespace_nowrap()
    .text_color(color)
    .bg(color + "22")
    .child(text);
}

function context(all) {
  const active = spaces().find((s) => s.active);
  const local = spaces().filter((s) => !s.machine && (all || s.active));
  const folders = panes().filter((p) => local.some((s) => s.tabs.some((t) => t.id === p.tab)));
  const cwd = active && !active.machine ? active.folder || focused()?.cwd : "";
  const children = terminals().filter(
    (t) => t.state === "live" && t.labels?.fleet && !t.address.includes("/"),
  );
  const roots = [
    ...new Set(
      [
        focused()?.cwd,
        ...local.map((s) => s.folder),
        ...folders.map((p) => p.cwd),
        ...(all ? children.map((t) => t.cwd) : []),
      ].filter(Boolean),
    ),
  ];
  return { cwd: cwd || appHome(), roots, key: JSON.stringify([active?.id, roots, all]) };
}

function sessions() {
  const data = [];
  for (const t of terminals()) {
    const pane = panes().find((p) => p.terminal === t.address);
    const agent = agents().find((a) => a.address === t.address);
    const app = t.labels?.agent || agent?.app || t.report?.app || t.program?.key;
    if (t.address.includes("/") || t.state === "finished" || !(agent || t.labels?.agent || t.program?.agent))
      continue;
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
    this.busy = new Set();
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

    cx.timer.every(3000, (cx) => {
      if (!visible()) return;
      if (this.demo) {
        cx.notify();
        return;
      }
      this.refresh(cx, false);
      if (this.stale) this.sync(cx);
      cx.notify();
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

  sync(cx) {
    const ctx = context(this.all);
    const id = "live:" + ctx.key;
    if (this.busy.has(id)) return;
    this.busy.add(id);
    cx.spawn(async (cx) => {
      try {
        this.live[ctx.key] = await this.bridge("live", { roots: ctx.roots });
        this.stale = false;
      } catch {
        this.stale = true;
      } finally {
        this.busy.delete(id);
        cx.notify();
      }
    });
  }

  load(cx, section, force) {
    const ctx = context(this.all);
    const key = ctx.key + section;
    const slot = this.cache[key];
    if (this.busy.has(key)) return;
    if (!force && slot && Date.now() - slot.at < refreshIntervals[section]) return;
    this.busy.add(key);
    const liveAgents = section === "usage" ? sessions() : [];
    cx.spawn(async (cx) => {
      try {
        const data = await this.bridge("collect", {
          cwd: ctx.cwd,
          roots: ctx.roots,
          section,
          agents: liveAgents,
        });
        this.cache[key] = {
          at: Date.now(),
          data: section === "resources" ? data : retainGroups(data, slot?.data),
        };
      } catch {
        this.cache[key] = { at: Date.now(), data: slot?.data, error: true };
      } finally {
        this.busy.delete(key);
        cx.notify();
      }
    });
  }

  refresh(cx, force) {
    this.load(cx, "resources", force);
    if (this.tab === "build") this.load(cx, "github", force);
    else if (this.tab === "quotas") this.load(cx, "usage", force);
    else if (this.tab === "repo") {
      this.load(cx, "quality", force);
      this.load(cx, "github", force);
      this.load(cx, "commits", force);
      this.load(cx, "cron", force);
    }
  }

  header(t) {
    const head = h_flex()
      .h(40)
      .flex_none()
      .items_center()
      .px(10)
      .gap(4)
      .child(div().flex_1().font_semibold().text_size(14).child("Factory"));

    if (this.demo) {
      head.child(
        div()
          .id("exit-demo")
          .px(8)
          .py(3)
          .rounded(6)
          .cursor_pointer()
          .text_size(11.5)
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
            .px(7)
            .py(3)
            .rounded(6)
            .cursor_pointer()
            .text_size(11.5)
            .text_color(active ? t.foreground : t.muted)
            .bg(active ? t.selected : t.chrome)
            .hover((s) => s.bg(t.hover))
            .on_click((_, cx) => {
              if (active) return;
              this.all = all;
              this.refresh(cx, false);
              this.sync(cx);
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
          .px(6)
          .py(3)
          .rounded(6)
          .cursor_pointer()
          .text_size(11.5)
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover))
          .on_click((_, cx) => {
            this.refresh(cx, true);
            this.sync(cx);
          })
          .child("Refresh"),
      )
      .child(
        div()
          .id("close")
          .p(4)
          .rounded(6)
          .cursor_pointer()
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover))
          .tooltip("Close Factory")
          .on_click(() => run("layout.hide", { id: "factory-dock" }))
          .child(icon("x", 13)),
      );
  }

  resourcesBar(t, resource) {
    const bar = h_flex()
      .flex_none()
      .mx(10)
      .px(10)
      .h(44)
      .gap(14)
      .items_center()
      .rounded(8)
      .bg(t.surface);
    for (const [i, label] of ["CPU", "RAM", "Disk"].entries()) {
      const [, value, note] = resource?.data?.[i] || [];
      const color = resource?.error ? t.muted : meterPercent(value) >= 90 ? t.blocked : t.accent;
      bar.child(
        v_flex()
          .flex_1()
          .gap(5)
          .when(!!note, (el) => el.tooltip(note))
          .child(
            h_flex()
              .items_center()
              .text_size(11.5)
              .child(div().flex_1().text_color(t.muted).child(label))
              .child(div().font_semibold().child(value || "—")),
          )
          .child(meter(value, color, t.border)),
      );
    }
    return bar;
  }

  attentionBanner(t, projects) {
    const items = [];
    if (this.stale) items.push({ label: "Fleet offline", detail: "Showing last update", tone: "blocked" });
    for (const p of projects) {
      for (const a of p.attention || []) items.push(a);
    }
    if (!items.length) return null;

    const box = v_flex().flex_none().mx(10).mt(8).gap(4);
    for (const [i, item] of items.entries()) {
      const color = item.tone === "error" ? t.ansi1 : t.blocked;
      box.child(
        h_flex()
          .id("attn-" + i)
          .px(9)
          .py(6)
          .gap(8)
          .rounded(7)
          .items_center()
          .bg(color + "18")
          .border_l(3)
          .border_color(color)
          .when(!!item.address, (el) =>
            el
              .cursor_pointer()
              .hover((s) => s.bg(color + "28"))
              .on_click(() => focusTerminal(item.address)),
          )
          .child(div().font_semibold().text_size(12).text_color(color).flex_none().child(item.label))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11.5)
              .text_color(t.muted)
              .tooltip(item.detail)
              .child(item.detail),
          ),
      );
    }
    return box;
  }

  tabBar(t) {
    const bar = h_flex()
      .flex_none()
      .mx(10)
      .mt(8)
      .p(3)
      .gap(4)
      .rounded(8)
      .bg(t.surface);
    for (const [id, label] of tabs) {
      const active = this.tab === id;
      bar.child(
        div()
          .id("tab-" + id)
          .flex_1()
          .py(5)
          .rounded(6)
          .text_center()
          .cursor_pointer()
          .text_size(12)
          .font_semibold()
          .text_color(active ? t.foreground : t.muted)
          .when(active, (el) => el.bg(t.selected))
          .hover((s) => (active ? s : s.bg(t.hover)))
          .on_click((_, cx) => {
            if (active) return;
            this.tab = id;
            this.scroll.scroll_to_item(0);
            this.refresh(cx, false);
            cx.notify();
          })
          .child(label),
      );
    }
    return bar;
  }

  sectionTitle(t, title, note = "") {
    return h_flex()
      .px(4)
      .pt(10)
      .pb(5)
      .items_center()
      .text_size(11.5)
      .child(div().flex_1().font_semibold().text_color(t.muted).child(title))
      .when(!!note, (el) => el.child(div().text_color(t.muted).child(note)));
  }

  renderBuild(t, body, projects, githubSlot) {
    const jobs = projects.flatMap((p) => p.jobs.map((j) => ({ ...j, repo: p.repo })));
    body.child(this.sectionTitle(t, "Active tasks", jobs.length ? String(jobs.length) : ""));

    if (!jobs.length) {
      body.child(
        div()
          .px(10)
          .py(12)
          .rounded(8)
          .bg(t.surface)
          .text_size(12)
          .text_color(t.muted)
          .child("No active tasks. Run bun fleet up specs/<name> to start a build."),
      );
    } else {
      for (const [i, job] of jobs.entries()) {
        const tone = t[statusTone(job.status)] || t.muted;
        const card = v_flex()
          .id("job-" + i)
          .p(9)
          .mb(6)
          .gap(5)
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
                  .font_semibold()
                  .text_size(12.5)
                  .child(job.title ? `${job.id} · ${job.title}` : `${job.id} · ${job.issue}`),
              )
              .child(pill(job.status, tone)),
          )
          .child(div().text_size(11.5).text_color(t.muted).child(taskMeta(job)));

        if (job.summary) {
          card.child(
            div()
              .text_size(11.5)
              .text_color(tone)
              .truncate()
              .tooltip(job.summary)
              .child(job.summary),
          );
        }

        if (job.checks?.length) {
          const row = h_flex().gap(6).flex_wrap();
          for (const c of job.checks) {
            const cColor = c.passed ? t.done : t.ansi1;
            row.child(pill((c.passed ? "✓ " : "✗ ") + c.name, cColor));
          }
          card.child(row);
        }
        body.child(card);
      }
    }

    const readyRows = (githubSlot?.data || [])
      .filter((g) => g.title.endsWith(" · Backlog"))
      .flatMap((g) => g.rows.filter((r) => r[1] === "ready"));
    if (readyRows.length) {
      body.child(this.sectionTitle(t, "Ready backlog", String(readyRows.length)));
      for (const [i, row] of readyRows.entries()) {
        const [title, , note] = row;
        const id = note?.split(" · ")[1] || "";
        body.child(
          h_flex()
            .id("ready-" + i)
            .px(8)
            .py(5)
            .gap(8)
            .rounded(6)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .child(div().text_size(11.5).text_color(t.ansi4).flex_none().child(id))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(title)),
        );
      }
    }
  }

  renderQuotas(t, body, slot) {
    if (!slot) {
      body.child(div().p(10).text_size(12).text_color(t.muted).child("Loading quotas…"));
      return;
    }
    const groups = slot.data || [];
    const quotas = groups.filter((g) => g.title !== "Sessions");
    const sessions = groups.find((g) => g.title === "Sessions");

    body.child(this.sectionTitle(t, "Shared quotas"));
    for (const [gi, g] of quotas.entries()) {
      const name = g.title.replace(" · shared quota", "");
      if (g.error || !g.rows.length) {
        body.child(div().px(8).py(4).text_size(12).text_color(t.muted).child(name + " · Unavailable"));
        continue;
      }
      for (const [ri, row] of g.rows.entries()) {
        const [label, value, note, reset] = row;
        if (!value) {
          body.child(div().px(8).py(4).text_size(12).text_color(t.muted).child(name + " · " + label));
          continue;
        }
        const time = countdown(reset).replace(/^Resets in /, "");
        const text = quotaLabel(name, label, note);
        const low = meterPercent(value) < 15;
        body.child(
          h_flex()
            .id(`quota-${gi}-${ri}`)
            .h(26)
            .px(8)
            .gap(8)
            .rounded(6)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .when(!!time, (el) => el.tooltip(text + " · Reset " + localStamp(reset)))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(text))
            .when(!!time, (el) =>
              el.child(div().flex_none().text_size(11).text_color(t.muted).child(time)),
            )
            .child(meter(value, low ? t.blocked : t.accent, t.border).w(44).flex_none())
            .child(
              div()
                .flex_none()
                .w(58)
                .whitespace_nowrap()
                .text_right()
                .text_size(12)
                .text_color(low ? t.blocked : t.foreground)
                .child(value),
            ),
        );
      }
    }

    body.child(this.sectionTitle(t, "Active sessions", sessions?.rows.length ? String(sessions.rows.length) : ""));
    if (!sessions?.rows.length) {
      body.child(div().px(8).py(6).text_size(12).text_color(t.muted).child("No active agent sessions."));
    } else {
      for (const [i, [label, value, note]] of sessions.rows.entries()) {
        body.child(
          h_flex()
            .id("sess-" + i)
            .h(26)
            .px(8)
            .gap(8)
            .rounded(6)
            .items_center()
            .hover((s) => s.bg(t.hover))
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(label))
            .child(div().flex_none().text_size(11.5).text_color(t.muted).child(sessionStats(value, note))),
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
          .min_h(24)
          .px(8)
          .py(3)
          .gap(8)
          .rounded(6)
          .items_center()
          .hover((s) => s.bg(t.hover))
          .tooltip([label, value, note].filter(Boolean).join(" · "))
          .when(opts.prefix, (el) =>
            el.child(div().flex_none().text_size(11.5).text_color(opts.prefixColor || t.muted).child(value || "")),
          )
          .child(div().flex_1().min_w(0).truncate().text_size(12).child(label))
          .when(!opts.prefix && !!value, (el) =>
            el.child(opts.badge ? pill(value, tone) : div().flex_none().text_size(11.5).text_color(tone).child(value)),
          )
          .when(opts.prefix && !!note, (el) =>
            el.child(div().flex_none().text_size(11).text_color(t.muted).child(note)),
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

    this.renderSimpleGroup(t, body, "pr", "Open pull requests", prs, { prefix: true, prefixColor: t.ansi4 });
    this.renderSimpleGroup(t, body, "ci", "CI runs", ci, { badge: true });
    this.renderSimpleGroup(t, body, "issue", "Open issues", issues, { prefix: true, prefixColor: t.ansi4 });
    this.renderSimpleGroup(t, body, "commit", "Recent commits", commits, { prefix: true, prefixColor: t.muted });
    this.renderSimpleGroup(t, body, "cron", "Schedules", cron);

    if (!prs.length && !ci.length && !issues.length && !commits.length && !cron.length) {
      body.child(div().p(10).text_size(12).text_color(t.muted).child("Loading repository data…"));
    }
  }

  render(cx) {
    const t = theme();
    const ctx = context(this.all);
    if (!visible()) this.last = null;

    const projects = this.demo ? this.sample || demo() : this.live[ctx.key] || [];
    const viewKey = ctx.key + "|" + this.tab;
    if (!checking() && visible()) {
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
      .px(10)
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
      .text_size(13)
      .text_color(t.foreground)
      .bg(t.chrome)
      .child(this.header(t))
      .child(this.resourcesBar(t, slot("resources")))
      .when(!!banner, (el) => el.child(banner))
      .child(this.tabBar(t))
      .child(body);
  }
}
