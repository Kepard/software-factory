import { countdown } from "./countdown.js";
import { div, View } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, exec, focused, layout, panes, readTextFile, run, spaces, terminals, theme, window } from "herdr";

const sections = [
  ["usage", "Agent usage"], ["quality", "Quality & CI"], ["github", "Issues & pull requests"],
  ["alerts", "Alerts & recovery"], ["cron", "Schedules"], ["commits", "Commits"]
];

function visible() {
  const panel = layout()?.children?.find(n => n.id === "work")?.children
    ?.find(n => n.id === "work-body")?.children?.find(n => n.id === "factory-dock");
  return window()?.visible !== false && panel && !panel.hidden;
}

function context(all) {
  const active = spaces().find(p => p.active);
  const local = spaces().filter(s => !s.machine && (all || s.active));
  const folders = panes().filter(p => local.some(s => s.tabs.some(t => t.id === p.tab)));
  const cwd = active && !active.machine ? focused()?.cwd || active.folder : "";
  const roots = all ? [...new Set(folders.map(p => p.cwd).filter(Boolean))] : [cwd].filter(Boolean);
  return { cwd: cwd || appHome(), roots, all, key: JSON.stringify([active?.id,roots,all]) };
}

function sessions() {
  const all = terminals();
  const data = [];
  for (const t of all) {
    const pane = panes().find(p => p.terminal === t.address);
    const agent = agents().find(a => a.address === t.address);
    const app = t.labels?.agent || agent?.app || t.report?.app || t.program?.key;
    if (t.address.includes("/") || t.state === "finished" || !(agent || t.labels?.agent || t.program?.agent)) continue;
    data.push({id:t.address, name:t.name, pid:t.pid, app:app || "agent", cwd:pane?.cwd || t.cwd || "", state:t.status});
  }
  return data;
}

async function collect(params) {
  const bun = JSON.parse(await readTextFile(appHome()+"/factory/local.json")).bun;
  const result = await exec(bun, [appHome() + "/factory/bridge.ts", "collect", JSON.stringify(params)],
    { cwd:appHome(), timeout:60000 });
  if (result.code !== 0) throw Error("Reader unavailable");
  return JSON.parse(result.stdout);
}

function button(id, title, action, color) {
  const t = theme();
  return h_flex().id(id).px(8).h(25).items_center().text_color(color || t.muted).rounded(6)
    .hover(el => el.bg(t.hover)).cursor_pointer().on_click(action).child(title);
}

function line(t, label, value, note, color) {
  return v_flex().gap(3).py(5).flex_none()
    .child(h_flex().gap(6).items_center()
      .child(div().min_w(0).flex_1().truncate().child(label))
      .child(div().flex_none().text_color(color || t.muted).child(value)))
    .when(!!note, el => el.child(div().text_size(11).text_color(t.dim).child(note)));
}

export default class FactoryPanel extends View {
  init(_, cx) {
    this.all = false;
    this.section = "";
    this.cache = {};
    this.loading = new Set();
    if (checking()) return;
    this.refresh(cx, true);
    cx.timer.every(5000, cx => {
      if (visible()) this.refresh(cx, false);
    });
  }

  refresh(cx, force) {
    const ctx = context(this.all);
    this.load("resources", ctx, cx, 4500);
    if (this.section && this.section !== "alerts")
      this.load(this.section, ctx, cx, force ? 0 : this.section === "commits" ? 10000 : 60000);
  }

  load(section, ctx, cx, interval) {
    const key = ctx.key + section, previous = this.cache[key];
    if (this.loading.has(key) || (previous && Date.now() - previous.time < interval)) return;
    this.loading.add(key);
    const request = { ...ctx, section, agents:section === "usage" ? sessions() : [] };
    cx.spawn(async cx => {
      try {
        const data = await collect(request);
        if (section !== "resources") {
          for (const group of data) if (group.error) {
            group.rows = previous?.data?.find(g => g.title === group.title)?.rows || [];
          }
        }
        this.cache[key] = {data, time:Date.now()};
      } catch {
        this.cache[key] = {data:previous?.data, time:Date.now(), error:true};
      } finally {
        this.loading.delete(key);
        cx.notify();
      }
    });
  }

  alerts(t) {
    const list = terminals();
    const watchdog = list.some(a => a.labels?.role === "watchdog" && a.state !== "finished");
    const rows = list.filter(a => a.state !== "finished" && (
      ["blocked","error"].includes(a.status) || Object.values(a.records || {}).some(r => r.state === "blocked")));
    return v_flex().gap(4).child(line(t, "Watchdog", watchdog ? "Running" : "Not connected",
        watchdog ? "" : "Live terminal alerts only. Recovery history needs the watchdog."))
      .children(rows.map(a => button("inspect-" + a.address, (a.name || a.address) + " · " +
        (a.status === "error" ? "Error" : "Needs input") + "   →",
        () => run("terminal.peek", {terminal:a.address}), t.blocked)));
  }

  detail(id, ctx, t) {
    if (id === "alerts") return this.alerts(t);
    const key = ctx.key + id, slot = this.cache[key];
    const box = v_flex().gap(8).pb(8);
    if (!slot) return box.child(div().text_color(t.muted).child("Loading…"));
    if (slot.error) box.child(div().text_color(t.blocked).child(slot.data ? "Showing earlier results" : "Unavailable · try Refresh"));
    for (const group of slot.data || []) {
      const area = v_flex().flex_none().gap(1)
        .child(div().text_size(11).text_color(t.dim).child(group.title));
      if (group.error) area.child(div().text_color(t.blocked).child(group.rows.length ? "Stale results" : "Unavailable"));
      if (!group.rows.length && !group.error) area.child(div().text_color(t.muted).py(4).child("None"));
      for (const [label,value,note,reset] of group.rows) {
        const color = /failure|action_required|changes_requested|failed/i.test(value) ? t.ansi1 :
          /success|approved/i.test(value) ? t.done : t.muted;
        area.child(line(t, label, value, [note,countdown(reset)].filter(Boolean).join(" · "), color));
      }
      box.child(area);
    }
    return box;
  }

  render(cx) {
    const t = theme(), ctx = context(this.all);
    if (!checking() && visible() && ctx.key !== this.last) {
      this.last = ctx.key;
      this.refresh(cx, true);
    }
    const resource = this.cache[ctx.key+"resources"];
    const body = v_flex().id("factory-list").flex_1().min_h(0).overflow_y_scrollbar().px(15);
    const meters = h_flex().gap(12).py(14);
    for (const [i,label] of ["CPU","RAM","Disk"].entries()) {
      const [,value,note] = resource?.data?.[i] || [];
      meters.child(v_flex().flex_1().gap(7)
        .child(h_flex().items_center().gap(4)
          .child(div().flex_1().text_size(11).text_color(t.muted).child(label))
          .child(div().text_size(12).child(value || "—")))
        .child(div().h(3).rounded(2).bg(t.border)
          .child(div().h(3).rounded(2).w(value || "0%").bg(parseInt(value) >= 90 ? t.blocked : t.accent)))
        .when(!!note, el => el.tooltip(note)));
    }
    body.child(meters);
    if (resource?.error) body.child(div().text_color(t.blocked).child("Resource data unavailable"));
    body.child(h_flex().items_center().py(5)
      .child(div().flex_1().text_size(11).text_color(t.dim).child("Project scope"))
      .children(["Current","All local"].map((label,i) => button("scope-"+i,label,(_,cx)=>{
        this.all = !!i; this.refresh(cx,true); cx.notify();
      },this.all === !!i ? t.accent : t.muted))));
    for (const [id,label] of sections) {
      const open = this.section === id;
      body.child(h_flex().id("section-"+id).flex_none().h(41).items_center()
        .border_t_1().border_color(t.border).cursor_pointer().hover(el=>el.bg(t.hover))
        .on_click((_,cx) => { this.section = open ? "" : id; this.refresh(cx,false); cx.notify(); })
        .child(div().flex_1().font_medium().text_color(open?t.accent:t.foreground).child(label))
        .child(div().text_color(t.dim).child(open ? "−" : "+")));
      if (open) body.child(this.detail(id,ctx,t));
    }
    return v_flex().size_full().min_h(0).text_size(12.5).text_color(t.foreground).bg(t.chrome)
      .child(h_flex().flex_none().px(12).h(42).items_center()
        .child(div().flex_1().pl(3).text_size(14).font_semibold().child("Factory"))
        .child(button("refresh","Refresh",(_,cx)=>{ this.refresh(cx,true);cx.notify(); }))
        .child(button("close","×",()=>run("layout.hide",{id:"factory-dock"}))))
      .child(body);
  }
}
