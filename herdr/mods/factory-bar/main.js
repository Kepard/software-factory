import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { remoteTab } from "./remote.js";
import {
  agents,
  appHome,
  checking,
  exec,
  hc,
  layout,
  machines,
  nextCommand,
  playSound,
  readTextFile,
  run,
  settings,
  spaces,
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
    const heard = new Map();
    const opening = new Set();
    cx.timer.every(2500, (cx) => {
      const fleetTerms = terminals().filter((t) => t.state === "live" && t.labels?.fleet);
      if (!fleetTerms.length) return;
      let hosts, list;
      for (const t of fleetTerms) {
        if (t.address.includes("/") && !t.labels["herdr.space"] && !t.labels["factory.shown"]) {
          hosts ??= machines();
          list ??= spaces();
          const args = remoteTab(t, hosts, list);
          if (args && !opening.has(t.address)) {
            opening.add(t.address);
            cx.spawn(async () => {
              try {
                await hc(args);
              } catch {
                // Retry on next snapshot after reconnect.
              } finally {
                opening.delete(t.address);
              }
            });
          }
        }
        const id = t.labels?.["factory.attention"];
        if (!id || t.labels?.role !== "lead") continue;
        const key = t.address + "/" + t.labels.fleet;
        if (heard.get(key) === id) continue;
        heard.set(key, id);
        if (t.status !== "blocked" && settings().sounds?.enabled) playSound("blocked");
      }
    });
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
      const changed = this.offline || this.feed.versions;
      this.feed = {};
      this.offline = false;
      if (changed && dock() && !dock().hidden) run("factory-panel.changed");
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
          const prevIncidents = this.feed.incidents;
          const wasOffline = this.offline;
          versions = data.versions;
          this.feed = data;
          this.offline = false;
          if (dock() && !dock().hidden) run("factory-panel.changed");
          if (prevIncidents !== data.incidents || wasOffline) cx.notify();
        }
      } catch {
        if (generation !== this.generation) return;
        const wasOffline = this.offline;
        this.offline = true;
        if (dock() && !dock().hidden) run("factory-panel.offline");
        if (!wasOffline) cx.notify();
      }
    });
  }

  render(cx) {
    if (!checking() && window()?.visible !== false) this.subscribe(cx);
    else if (this.key) {
      this.key = null;
      this.generation++;
    }
    const t = theme();
    const panel = dock();
    const count = this.feed.incidents;
    const color = this.offline ? t.blocked : t.ansi1;
    const waiting = agents().filter((a) => a.status === "blocked" || a.status === "error");
    const active = panel && !panel.hidden;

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
      .child(
        h_flex()
          .id("factory-dashboard-toggle")
          .h(23)
          .items_center()
          .gap(6)
          .px(8)
          .rounded(7)
          .cursor_pointer()
          .tooltip("Factory  ·  Ctrl Alt F")
          .bg(active ? t.selected : t.chrome)
          .hover((s) => s.bg(t.hover))
          .text_color(active ? t.foreground : t.muted)
          .on_click(() => run("layout.toggle", { id: "factory-dock" }))
          .child(svg("mods/workspace-chrome/panel-right.svg").size(13))
          .child("Factory"),
      )
      .when(this.offline || !!count, (el) =>
        el.child(
          h_flex()
            .id("factory-alerts")
            .h(20)
            .px(7)
            .gap(5)
            .rounded(5)
            .items_center()
            .text_size(11)
            .font_medium()
            .text_color(color)
            .bg(color + "26")
            .hover((row) => row.bg(color + "38"))
            .cursor_pointer()
            .on_click(() => {
              run("layout.show", { id: "factory-dock" });
              run("factory-panel.build");
            })
            .child(div().size(6).rounded(3).bg(color))
            .child(this.offline ? "Fleet offline" : count + (count === 1 ? " alert" : " alerts")),
        ),
      )
      .when(waiting.length > 0, (el) =>
        el.child(div().flex_1()).child(
          h_flex()
            .id("factory-waiting")
            .h(20)
            .px(7)
            .gap(5)
            .rounded(5)
            .items_center()
            .text_size(11)
            .font_medium()
            .text_color(t.blocked)
            .bg(t.blocked + "26")
            .hover((s) => s.bg(t.blocked + "38"))
            .cursor_pointer()
            .on_click(() => run("terminal.peek", { terminal: waiting[0].address }))
            .child(div().size(6).rounded(3).bg(t.blocked))
            .child(waiting.length === 1 ? "1 needs you" : waiting.length + " need you"),
        ),
      );
  }
}
