import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  exec,
  layout,
  nextCommand,
  readTextFile,
  run,
  terminals,
  theme,
  window,
} from "herdr";

function dock(node = layout()) {
  if (node?.id === "factory-dock") return node;
  for (const child of node?.children ?? []) {
    const found = dock(child);
    if (found) return found;
  }
}

export default class FactoryBar extends View {
  init(_, cx) {
    this.feed = {};
    this.generation = 0;
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const action = await nextCommand();
        if (action === "dashboard") run("layout.toggle", { id: "factory-dock" });
        cx.notify();
      }
    });
    cx.timer.every(5000, (cx) => {
      if (this.offline && window()?.visible !== false) this.subscribe(cx, true);
    });
  }

  subscribe(cx, retry = false) {
    const names = [
      ...new Set(
        terminals()
          .filter((t) => !t.address.includes("/") && t.state === "live")
          .map((t) => t.labels?.fleet)
          .filter((n) => /^fleet-[a-z0-9._-]{1,26}$/.test(n)),
      ),
    ].sort();
    const key = JSON.stringify(names);
    if (!retry && this.key === key) return;
    this.key = key;
    const generation = ++this.generation;
    if (!names.length) {
      const wasConnected = this.offline || this.feed.versions;
      this.feed = {};
      this.offline = false;
      if (wasConnected && dock() && !dock().hidden) run("factory-panel.changed");
      return;
    }
    cx.spawn(async (cx) => {
      let versions = {};
      try {
        const bun = JSON.parse(await readTextFile(appHome() + "/factory/local.json")).bun;
        while (generation === this.generation) {
          const result = await exec(
            bun,
            [appHome() + "/factory/bridge.ts", "listen", JSON.stringify({ names, versions })],
            { cwd: appHome(), timeout: 55000 },
          );
          if (generation !== this.generation) return;
          if (result.code !== 0) throw Error("Fleet offline");
          const data = JSON.parse(result.stdout);
          if (!data) continue;
          versions = data.versions;
          this.feed = data;
          this.offline = false;
          if (dock() && !dock().hidden) run("factory-panel.changed");
          cx.notify();
        }
      } catch {
        if (generation !== this.generation) return;
        this.offline = true;
        if (dock() && !dock().hidden) run("factory-panel.offline");
        cx.notify();
      }
    });
  }

  render(cx) {
    if (!checking() && window()?.visible !== false) this.subscribe(cx);
    else if (this.key) {
      this.key = null;
      this.generation++;
    }
    const t = theme(),
      panel = dock();
    const waiting = agents().filter((a) => a.status === "blocked" || a.status === "error");
    const button = (id, label, key) => {
      const active = panel && !panel.hidden;
      return h_flex()
        .id(id + "-toggle")
        .h(23)
        .items_center()
        .gap(6)
        .px(8)
        .rounded(7)
        .cursor_pointer()
        .tooltip(label + "  ·  " + key)
        .bg(active ? t.selected : t.chrome)
        .hover((s) => s.bg(t.hover))
        .text_color(active ? t.foreground : t.muted)
        .on_click(() => run("layout.toggle", { id: "factory-dock" }))
        .child(svg("mods/workspace-chrome/panel-right.svg").size(13))
        .child(label);
    };
    const notice = (section, glyph, label, color) =>
      h_flex()
        .id("factory-" + section)
        .h(22)
        .px(7)
        .gap(5)
        .rounded(6)
        .items_center()
        .text_color(color)
        .bg(color + "1c")
        .hover((el) => el.bg(color + "30"))
        .cursor_pointer()
        .on_click(() => {
          run("layout.show", { id: "factory-dock" });
          run("factory-panel." + section);
        })
        .child(svg("mods/workspace-chrome/" + glyph + ".svg").size(13))
        .child(label);
    const { pending, incidents } = this.feed;
    return h_flex()
      .size_full()
      .items_center()
      .px(8)
      .gap(4)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted)
      .bg(t.chrome)
      .child(button("factory-dashboard", "Factory", "Ctrl Alt F"))
      .when(this.offline, (el) => el.child(notice("alerts", "monitor", "Fleet offline", t.blocked)))
      .when(!this.offline && !!pending, (el) =>
        el.child(
          notice(
            "questions",
            "square-pen",
            pending + (pending === 1 ? " question" : " questions"),
            t.blocked,
          ),
        ),
      )
      .when(!this.offline && !!incidents, (el) =>
        el.child(notice("alerts", "monitor", incidents + (incidents === 1 ? " alert" : " alerts"), t.ansi1)),
      )
      .when(waiting.length > 0, (el) =>
        el.child(div().flex_1()).child(
          div()
            .id("factory-waiting")
            .text_color(t.blocked)
            .cursor_pointer()
            .px(8)
            .on_click(() => run("terminal.peek", { terminal: waiting[0].address }))
            .child(waiting.length === 1 ? "1 needs attention" : waiting.length + " need attention"),
        ),
      );
  }
}
