import {
  demo,
  questions,
  selection,
  keyAction,
  retainGroups,
  questionStatus,
  overflowMotion,
  refreshIntervals,
  sessionStats,
  quotaLabel,
  fleetSummary,
  meterPercent,
  statusTone,
} from "./model.js";
import { countdown, localStamp } from "./countdown.js";
import { div, View, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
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
  settings,
  terminals,
  theme,
  window,
} from "herdr";

const sections = [
  ["questions", "Questions", "square-pen"],
  ["usage", "Agent usage", "terminal"],
  ["quality", "Quality & CI", "circle-check"],
  ["github", "Issues & pull requests", "git-compare"],
  ["alerts", "Alerts & recovery", "monitor"],
  ["cron", "Schedules", "clock"],
  ["commits", "Commits", "git-branch"],
];

const icon = (name, size = 14) =>
  svg("mods/workspace-chrome/" + name + ".svg")
    .size(size)
    .flex_none();
const join = (...parts) => parts.filter(Boolean).join(" · ");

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

function context(all) {
  const active = spaces().find((p) => p.active);
  const local = spaces().filter((s) => !s.machine && (all || s.active));
  const folders = panes().filter((p) => local.some((s) => s.tabs.some((t) => t.id === p.tab)));
  const cwd = active && !active.machine ? focused()?.cwd || active.folder : "";
  const children = terminals().filter(
    (t) => t.state === "live" && t.labels?.fleet && !t.address.includes("/"),
  );
  const roots = all
    ? [
        ...new Set(
          [...folders.map((p) => p.cwd), ...local.map((s) => s.folder), ...children.map((t) => t.cwd)].filter(
            Boolean,
          ),
        ),
      ]
    : [cwd].filter(Boolean);
  return { cwd: cwd || appHome(), roots, all, key: JSON.stringify([active?.id, roots, all]) };
}

function sessions() {
  const all = terminals();
  const data = [];
  for (const t of all) {
    const pane = panes().find((p) => p.terminal === t.address);
    const agent = agents().find((a) => a.address === t.address);
    const app = t.labels?.agent || agent?.app || t.report?.app || t.program?.key;
    if (t.labels?.role === "watchdog") continue;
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

async function collect(params, action = "collect") {
  const bun = JSON.parse(await readTextFile(appHome() + "/factory/local.json")).bun;
  const result = await exec(bun, [appHome() + "/factory/bridge.ts", action, JSON.stringify(params)], {
    cwd: appHome(),
    timeout: 60000,
  });
  if (result.code !== 0) throw Error("Reader unavailable");
  return JSON.parse(result.stdout);
}

function button(id, title, action, color) {
  const t = theme();
  return h_flex()
    .id(id)
    .px(6)
    .h(26)
    .items_center()
    .text_color(color || t.muted)
    .rounded(6)
    .hover((el) => el.bg(t.hover))
    .cursor_pointer()
    .on_click(action)
    .child(title);
}

function badge(label, color) {
  return h_flex()
    .flex_none()
    .items_center()
    .rounded(5)
    .h(19)
    .px(6)
    .text_size(11.5)
    .font_medium()
    .bg(color + "1c")
    .text_color(color)
    .child(label);
}

function meter(value, color, track) {
  return div()
    .h(5)
    .rounded(3)
    .bg(track)
    .child(
      div()
        .h(5)
        .rounded(3)
        .w(meterPercent(value) + "%")
        .bg(color),
    );
}

export default class FactoryPanel extends View {
  init(_, cx) {
    this.all = false;
    this.measurements = new Map();
    this.scroll = ScrollHandle.new();
    this.cache = {};
    this.loading = new Set();
    this.live = {};
    this.sequence = 0;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Your answer" });
    this.input.on("submit", (_, cx) => {
      const q = selection(this.rows, this.selected);
      if (q && this.typing === q.key) this.submit(q, this.input.value(), cx);
    });
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const action = await nextCommand();
        if (action === "offline" && !this.demo) this.stale = true;
        if (action === "changed") this.sync(cx);
        if (action === "live") {
          this.demo = false;
          this.all = false;
          this.scroll.scroll_to_item(0);
          this.message = "";
          this.selected = null;
          this.typing = null;
          this.editing = null;
          this.refresh(cx, true);
        }
        if (
          ["questions", "alerts", "demo", "quality", "github", "usage", "cron", "commits"].includes(action)
        ) {
          this.demo = action === "demo";
          if (this.demo) {
            this.sample = demo();
            this.stale = false;
          }
          this.all = action === "questions" || action === "alerts";
          this.selected = null;
          this.typing = null;
          this.editing = null;
          this.message = "";
          this.jump = this.demo ? "questions" : action;
          if (this.jump === "questions") this.handle.focus();
          this.refresh(cx, true);
        }
        cx.notify();
      }
    });
    cx.timer.every(5000, (cx) => {
      if (visible()) this.refresh(cx, false);
    });
  }

  refresh(cx, force) {
    const ctx = context(this.all);
    if (force || this.stale) this.sync(cx);
    for (const [section, interval] of Object.entries(refreshIntervals)) {
      if (!this.demo || section === "resources") this.load(section, ctx, cx, force ? 0 : interval);
    }
  }

  load(section, ctx, cx, interval) {
    const key = ctx.key + section,
      previous = this.cache[key];
    if (this.loading.has(key) || (previous && Date.now() - previous.time < interval)) return;
    this.loading.add(key);
    const request = { ...ctx, section, agents: section === "usage" ? sessions() : [] };
    cx.spawn(async (cx) => {
      try {
        const result = await collect(request);
        const data = section === "resources" ? result : retainGroups(result, previous?.data);
        this.cache[key] = { data, time: Date.now() };
      } catch {
        this.cache[key] = { data: previous?.data, time: Date.now(), error: true };
      } finally {
        this.loading.delete(key);
        cx.notify();
      }
    });
  }

  sync(cx) {
    if (this.demo || !visible()) return;
    const ctx = context(this.all);
    if (this.reading === ctx.key) {
      this.pending = true;
      return;
    }
    const runId = ++this.sequence;
    this.reading = ctx.key;
    cx.spawn(async (cx) => {
      try {
        do {
          this.pending = false;
          const data = await collect({ roots: ctx.roots }, "live");
          if (runId !== this.sequence) return;
          this.live[ctx.key] = data;
          this.stale = false;
          cx.notify();
        } while (this.pending && visible());
      } catch {
        if (runId === this.sequence) this.stale = true;
      } finally {
        if (runId === this.sequence) this.reading = null;
        cx.notify();
      }
    });
  }

  focus(address) {
    if (this.demo || !terminals().some((t) => t.address === address && t.state === "live")) return;
    run(agents().some((a) => a.address === address) ? "agent.focus" : "terminal.peek", { terminal: address });
  }

  act(action, cx) {
    const rows = this.rows || [],
      q = selection(rows, this.selected);
    if (action === "close") {
      run("layout.hide", { id: "factory-dock" });
      return;
    }
    if (!q || this.sending) return;
    if (action === "focus") return this.focus(q.address);
    if (action === "next" || action === "previous") {
      this.selected = selection(rows, q.key, action === "next" ? 1 : -1).key;
      this.scroll.scroll_to_item(this.rows.findIndex((row) => row.key === this.selected) + 1);
      this.editing = null;
      this.typing = null;
      this.handle.focus();
    } else if (action === "type") {
      this.typing = q.key;
      this.input.set_value("");
      this.input.focus();
    } else if (action) this.submit(q, action, cx);
    cx.notify();
  }

  submit(q, value, cx) {
    this.selected = q.key;
    if (!value.trim() || this.sending || this.stale) return;
    if (this.demo) {
      q.answer = { text: q.options[Number(value) - 1] || value, by: "user" };
      this.sample[0].questions.find((x) => x.id === q.id).answer = q.answer;
      this.typing = null;
      this.editing = null;
      cx.notify();
      return;
    }
    const choice = {
      root: q.root,
      fleet: q.fleet,
      address: q.address,
      id: q.id,
      at: q.at,
      previous: q.answer?.at,
      value,
    };
    this.sending = q.key;
    this.message = "Saving…";
    cx.spawn(async (cx) => {
      try {
        const result = await collect(choice, "answer");
        this.message = result.queued ? "Saved · delivery queued" : "Answer delivered";
        this.typing = null;
        this.editing = null;
        this.input.set_value("");
      } catch {
        this.message = "Check the latest answer before retrying.";
      } finally {
        this.sending = null;
        this.sync(cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  // Measure the viewport and an unconstrained line separately. Moving only the
  // inner line leaves the hover target and the other columns stationary.
  text(id, value, color, size = 12.5) {
    const text = String(value ?? "").replace(/[\r\n\t]+/g, " ");
    let m = this.measurements.get(id);
    if (!m) {
      m = {};
      this.measurements.set(id, m);
    }
    m.frame = this.frame;
    const update = (field, width, cx) => {
      if (m[field] === width) return;
      m[field] = width;
      if (this.hover === id) cx.notify();
    };
    const { left, duration, delay } = overflowMotion(m.content, m.viewport, this.zoom, this.hover === id);
    return h_flex()
      .id("clip-" + id)
      .relative()
      .flex_1()
      .min_w(0)
      .overflow_hidden()
      .items_center()
      .text_size(size)
      .text_color(color)
      .on_size_change((box, cx) => update("viewport", box.width, cx))
      .on_hover((inside, cx) => {
        if (inside) this.hover = id;
        else if (this.hover === id) this.hover = null;
        if (m.content > m.viewport) cx.notify();
      })
      .child(
        div()
          .id("strip-" + id)
          .relative()
          .flex_none()
          .whitespace_nowrap()
          .on_size_change((box, cx) => update("content", box.width, cx))
          .opacity(left ? 1 : 0)
          .left(left)
          .transition("left", { duration, delay, easing: "linear" })
          .child(text),
      )
      .when(!left, (el) => el.child(div().absolute().inset_0().truncate().child(text)));
  }

  row(id, label, value = "", options = {}) {
    const t = this.colors;
    const row = h_flex()
      .id("row-" + id)
      .min_w(0)
      .h(24)
      .flex_none()
      .items_center()
      .px(8)
      .gap(7)
      .rounded(6)
      .hover((s) => s.bg(t.hover));
    if (options.action) row.cursor_pointer().on_click(options.action);
    if (options.glyph) row.child(icon(options.glyph, 13).text_color(options.prefixColor));
    if (options.prefix)
      row.child(
        div()
          .flex_none()
          .text_size(11.5)
          .text_color(options.prefixColor || t.muted)
          .child(options.prefix),
      );
    row.child(this.text(id, label, options.ink || t.foreground, options.size));
    if (value) {
      const color = options.color || t[statusTone(value)];
      if (options.long) row.child(this.text(id + "-value", value, color, 11.5).max_w("46%"));
      else if (options.badge) row.child(badge(value, color));
      else row.child(div().flex_none().text_size(12).text_color(color).child(value));
    }
    return row;
  }

  heading(title, glyph, note, color) {
    const t = this.colors;
    return h_flex()
      .h(34)
      .flex_none()
      .px(8)
      .items_center()
      .gap(7)
      .text_color(t.foreground)
      .font_semibold()
      .text_size(13)
      .child(icon(glyph, 15).text_color(t.accent))
      .child(div().flex_1().min_w(0).truncate().child(title))
      .when(!!note, (el) => el.child(badge(note, color)));
  }

  card(color) {
    return v_flex()
      .flex_none()
      .min_w(0)
      .rounded(7)
      .bg(this.colors.surface)
      .border_l(3)
      .border_color(color)
      .py(4)
      .mb(5);
  }

  question(q) {
    const t = this.colors,
      key = q.key;
    const select = (_, cx) => {
      this.selected = key;
      this.handle.focus();
      cx.notify();
    };
    const box = this.card(q.answer ? t.border : q.onlyUser ? t.blocked : t.accent)
      .id("question-" + key)
      .when(this.selected === key && this.handle.is_focused(), (el) => el.bg(t.selected));
    box
      .child(
        this.row(key + "-title", join(q.repo, q.id, q.from), questionStatus(q), {
          ink: t.muted,
          size: 12,
          badge: true,
          action: select,
        }),
      )
      .child(
        this.row(key + "-question", q.text, this.demo ? "" : "Focus", {
          action: this.demo ? select : () => this.focus(q.address),
          color: t.accent,
          size: 13,
        }).font_medium(),
      );
    if (q.why) box.child(this.row(key + "-why", q.why, "", { ink: t.muted, size: 11.5 }));
    if (q.answer)
      box.child(
        this.row(key + "-answer", q.answer.text, "Change", {
          prefix: "Answer",
          color: t.accent,
          action: (_, cx) => {
            this.editing = key;
            select(_, cx);
          },
        }),
      );
    if ((!q.answer || this.editing === key) && !this.stale) {
      for (const [i, option] of q.options.entries()) {
        box.child(
          this.row(key + "-option-" + i, option, i ? "" : "Recommended", {
            prefix: String(i + 1),
            prefixColor: t.accent,
            badge: true,
            color: t.accent,
            action: (_, cx) => this.submit(q, String(i + 1), cx),
          }),
        );
      }
      if (this.typing === key) {
        box.child(
          h_flex()
            .items_center()
            .gap(4)
            .px(8)
            .child(Input.new(this.input).h(28).flex_1().min_w(0).px(8).rounded(6).bg(t.hover))
            .child(
              button("send-answer", "Answer", (_, cx) => this.submit(q, this.input.value(), cx), t.accent),
            ),
        );
      } else
        box.child(
          button("type-" + key, "Type an answer", (_, cx) => {
            this.selected = key;
            this.act("type", cx);
          }),
        );
    }
    if (this.message && this.selected === key)
      box.child(this.row(key + "-message", this.message, "", { ink: t.muted, size: 11.5 }));
    return box;
  }

  results(box) {
    const t = this.colors;
    for (const p of this.projects)
      for (const j of p.jobs) {
        const key = p.fleet + "-" + j.id;
        const focus = !this.demo && j.address ? () => this.focus(j.address) : undefined;
        const color = t[statusTone(j.status)];
        const card = this.card(color);
        card.child(
          this.row(key, join(j.issue, j.agent), j.status, { action: focus, badge: true }).font_medium(),
        );
        if (j.pulse) {
          card.child(
            this.row(key + "-pulse", join(j.pulse.step, j.pulse.text), j.pulse.progress + "%", {
              color: t.accent,
            }),
          );
          card.child(meter(j.pulse.progress, t.accent, t.border).mx(8).mt(2).mb(4));
        }
        if (j.report) card.child(this.row(key + "-report", j.report, "", { prefix: "Report", size: 12 }));
        if (j.verdict)
          card.child(this.row(key + "-review", j.verdict, j.head, { prefix: "Review", size: 12 }));
        for (const [i, c] of j.checks.entries())
          card.child(
            this.row(
              key + "-check-" + i,
              c.name,
              c.passed === null ? "Not run" : c.passed ? "Passed" : "Failed",
              {
                size: 12,
                ink: t.muted,
                glyph: c.passed === null ? "minus" : c.passed ? "check" : "x",
                prefixColor: c.passed === null ? t.muted : c.passed ? t.done : t.ansi1,
              },
            ),
          );
        box.child(card);
      }
  }

  alerts(box) {
    const t = this.colors;
    const seen = new Set();
    for (const p of this.projects) {
      if (!p.version && !p.watchdog) continue;
      if (this.all)
        box.child(this.row("watch-" + p.fleet, p.repo, p.watchdog ? "Watchdog on" : "Watchdog off"));
      for (const a of p.alerts) {
        seen.add(a.address);
        box.child(
          this.row("alert-" + p.fleet + a.address, a.name, a.condition, {
            action: () => this.focus(a.address),
            badge: true,
          }),
        );
      }
      for (const [i, e] of p.history.entries())
        box.child(
          this.row(
            "event-" + p.fleet + i,
            e.text,
            localStamp(e.at),
            { size: 12, ink: t.muted },
          ),
        );
    }
    if (this.demo) return;
    for (const a of terminals()) {
      if (a.state !== "live" || seen.has(a.address) || a.address.includes("/")) continue;
      if (a.labels?.fleet && !this.projects.some((p) => p.fleet === a.labels.fleet)) continue;
      if (
        !a.labels?.fleet &&
        !this.all &&
        !panes().some(
          (p) =>
            p.terminal === a.address &&
            spaces().some((s) => s.active && s.tabs.some((tab) => tab.id === p.tab)),
        )
      )
        continue;
      if (
        ["blocked", "error"].includes(a.status) ||
        Object.values(a.records || {}).some((r) => r.state === "blocked")
      )
        box.child(
          this.row(
            "inspect-" + a.address,
            a.name || a.address,
            a.status === "error" ? "Error" : "Needs input",
            { action: () => this.focus(a.address), color: t.blocked },
          ),
        );
    }
  }

  usage(box, id, group, row) {
    const t = this.colors;
    const [label, value, note, reset] = row;
    if (group.title === "Sessions") {
      const [tokens, process] = sessionStats(value, note);
      const stats = join(
        tokens === "No token data" ? "N/A tok" : tokens,
        process?.replace(" MB  ", "MB  ").replace("Process usage unavailable", "CPU & RAM N/A"),
      );
      box.child(
        h_flex()
          .id("session-" + id)
          .h(24)
          .px(8)
          .gap(6)
          .items_center()
          .rounded(5)
          .hover((el) => el.bg(t.hover))
          .tooltip(join(label, value, note))
          .child(this.text(id, label, t.foreground, 12.5))
          .child(
            this.text(id + "-stats", stats, t.muted, 11.5)
              .flex_none()
              .w("66%")
              .max_w(210),
          ),
      );
      return;
    }
    const name = group.title.replace(" · shared quota", "");
    if (!value) {
      box.child(this.row(id, group.title, label, { ink: t.muted }));
      return;
    }
    const time = countdown(reset).replace(/^Resets in /, "");
    const text = quotaLabel(name, label, note);
    const low = meterPercent(value) < 15;
    const line = h_flex()
      .id("quota-" + id)
      .flex_none()
      .h(24)
      .gap(7)
      .px(8)
      .rounded(6)
      .items_center()
      .hover((s) => s.bg(t.hover));
    // The label absorbs width changes so both quota columns stay at the right edge.
    if (time) line.tooltip(join(text, "Reset " + localStamp(reset)));
    line
      .child(this.text(id, text, t.foreground, 12))
      .when(!!time, (el) =>
        el.child(
          h_flex()
            .gap(4)
            .items_center()
            .flex_none()
            .text_color(t.muted)
            .text_size(11.5)
            .child(icon("clock", 11))
            .child(time),
        ),
      )
      .child(
        meter(value, low ? t.blocked : t.accent, t.border)
          .w(40)
          .flex_none(),
      )
      .child(
        div()
          .flex_none()
          .w(56)
          .text_right()
          .whitespace_nowrap()
          .text_size(12)
          .text_color(low ? t.blocked : t.foreground)
          .child(value),
      );
    box.child(line);
  }

  groupRows(box, id, slot) {
    const t = this.colors;
    for (const [index, g] of (slot?.data || []).entries()) {
      const base = id + "-" + index;
      const split = g.title.lastIndexOf(" · ");
      const repo = split < 0 ? "" : g.title.slice(0, split),
        name = g.title.slice(split + 3);
      if (g.error)
        box.child(
          this.row(base + "-error", g.title, g.rows.length ? "Stale" : "Unavailable", { color: t.blocked }),
        );
      if (!g.rows.length) continue;
      if (this.all && repo && id !== "usage" && !g.error)
        box.child(this.row(base + "-repo", repo, name, { ink: t.muted, size: 11.5 }));
      for (const [i, row] of g.rows.entries()) {
        const key = base + "-" + i,
          [label, value, note] = row;
        if (id === "usage") this.usage(box, key, g, row);
        else if (id === "commits")
          box.child(this.row(key, label, note, { prefix: value, prefixColor: t.muted }));
        else if (id === "github") {
          const ref = note?.match(/#\d+/)?.[0] || value;
          const state = note
            ? join(value, note.split(" · ").slice(2).join(", "))
            : name === "Open PRs"
              ? "PR"
              : ref?.startsWith("#")
                ? "Issue"
                : "";
          box.child(
            this.row(key, label, state, { prefix: ref, prefixColor: t.ansi4, long: state.length > 14 }),
          );
        } else {
          const text = id === "quality" && note?.includes("#") ? join(note, label) : join(label, note);
          box.child(
            this.row(key, text, value, {
              long: value?.length > 16,
              badge: id === "quality" && statusTone(value) !== "muted",
            }),
          );
        }
      }
    }
  }

  resources(resource) {
    const t = this.colors;
    const meters = h_flex().flex_none().gap(14).px(10).h(50).items_center().rounded(8).bg(t.surface);
    for (const [i, label] of ["CPU", "RAM", "Disk"].entries()) {
      const [, value, note] = resource?.data?.[i] || [];
      const color = resource?.error ? t.muted : meterPercent(value) >= 90 ? t.blocked : t.accent;
      meters.child(
        v_flex()
          .flex_1()
          .gap(6)
          .child(
            h_flex()
              .items_center()
              .text_size(12)
              .child(div().flex_1().text_color(t.muted).child(label))
              .child(
                div()
                  .font_semibold()
                  .child(value || "—"),
              ),
          )
          .child(meter(value, color, t.border))
          .when(!!note, (el) => el.tooltip(note)),
      );
    }
    return meters;
  }

  header(t) {
    const head = h_flex()
      .h(42)
      .flex_none()
      .items_center()
      .px(8)
      .gap(2)
      .child(div().pl(4).flex_1().font_semibold().text_size(15).child("Factory"));
    if (this.demo)
      head.child(button("exit-demo", "Demo · Return to live", () => run("factory-panel.live"), t.accent));
    else
      for (const [i, label] of ["Current", "All local"].entries()) {
        const active = this.all === !!i;
        head.child(
          button(
            "scope-" + i,
            label,
            (_, cx) => {
              if (active) return;
              this.all = !!i;
              this.selected = null;
              this.typing = null;
              this.editing = null;
              this.message = "";
              this.scroll.scroll_to_item(0);
              cx.notify();
            },
            active ? t.accent : t.muted,
          )
            .text_size(11.5)
            .bg(active ? t.selected : t.chrome),
        );
      }
    return head
      .child(button("refresh", "Refresh", (_, cx) => this.refresh(cx, true)).text_size(11.5))
      .child(
        button("close", icon("x", 14), () => run("layout.hide", { id: "factory-dock" })).tooltip(
          "Close Factory",
        ),
      );
  }

  render(cx) {
    const t = (this.colors = theme()),
      ctx = context(this.all);
    this.frame = (this.frame || 0) + 1;
    this.zoom = settings().zoom || 1;
    if (!visible()) {
      this.last = null;
      this.hover = null;
    }
    const snapshot = this.demo ? this.sample : this.live[ctx.key];
    this.projects = snapshot || [];
    this.rows = questions(this.projects);
    const summary = fleetSummary(snapshot, this.stale);
    if (!checking() && visible() && ctx.key !== this.last) {
      this.last = ctx.key;
      this.refresh(cx, false);
      if (!this.stale) this.sync(cx);
    }
    const slot = (id) => this.cache[ctx.key + id];
    const resources = slot("resources");
    const body = v_flex()
      .id("factory-list")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .mode("hover")
      .track_scroll(this.scroll)
      .px(8)
      .pb(8);
    let at = 0;
    for (const [id, title, glyph] of sections) {
      if (this.demo && !["questions", "quality", "alerts"].includes(id)) continue;
      if (id === this.jump) {
        this.scroll.scroll_to_item(at);
        this.jump = null;
      }
      const data = slot(id);
      const n = (data?.data || []).reduce((total, group) => total + group.rows.length, 0);
      let note = "",
        color = t.muted;
      if (id === "questions" || id === "alerts") {
        note = summary[id];
        color = t[summary[id + "Tone"]];
      } else if (!this.demo) {
        if (!data) note = "Loading…";
        else if (data.error) {
          note = data.data ? "Stale" : "Unavailable";
          color = t.blocked;
        } else if (!n && !data.data?.some((g) => g.error))
          note = id === "quality" ? "No CI or PRs" : id === "cron" ? "None scheduled" : "None";
        else if (id === "commits" || id === "github") note = n ? String(n) : "";
      }
      if (id === "quality" && summary.jobs && !data?.error && (this.demo || data)) note = summary.jobs;
      body.child(
        this.heading(title, glyph, note, color).when(at > 0, (el) =>
          el.mt(4).border_t(1).border_color(t.border),
        ),
      );
      at++;
      if (id === "questions") {
        for (const q of this.rows) {
          body.child(this.question(q));
          at++;
        }
        continue;
      }
      const box = v_flex().flex_none().min_w(0);
      if (id === "quality") this.results(box);
      if (id === "alerts") this.alerts(box);
      else if (!this.demo) this.groupRows(box, id, data);
      body.child(box);
      at++;
    }
    for (const [id, m] of this.measurements)
      if (m.frame !== this.frame) {
        this.measurements.delete(id);
        if (id === this.hover) this.hover = null;
      }
    return v_flex()
      .id("factory-panel")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (!this.handle.is_focused() || e.is_held) return;
        const action = keyAction(e.keystroke, selection(this.rows, this.selected));
        if (action) {
          cx.stop_propagation();
          this.act(action, cx);
        }
      })
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_size(13)
      .text_color(t.foreground)
      .bg(t.chrome)
      .child(this.header(t))
      .child(this.resources(resources).mx(8))
      .when(this.stale || !!resources?.error, (el) =>
        el.child(
          div()
            .px(16)
            .text_size(12)
            .text_color(t.blocked)
            .child(this.stale ? "Fleet offline" : "Resource readings unavailable"),
        ),
      )
      .child(body);
  }
}
