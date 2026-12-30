import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, checking, layout, nextCommand, run, theme } from "herdr";

function dock() {
  return layout()?.children?.find(x => x.id === "work")?.children
    ?.find(x => x.id === "work-body")?.children?.find(x => x.id === "factory-dock");
}

export default class FactoryBar extends View {
  init(_, cx) {
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const action = await nextCommand();
        if (action === "dashboard") run("layout.toggle", { id: "factory-dock" });
        cx.notify();
      }
    });
  }

  render() {
    const t = theme(), panel = dock();
    const waiting = agents().filter(a => a.status === "blocked" || a.status === "error");
    const button = (id, label, key) => {
      const active = panel && !panel.hidden;
      return h_flex().id(id + "-toggle").h(23).items_center().gap(7).px(9).rounded(6)
        .cursor_pointer().tooltip(label + "  ·  " + key).bg(active ? t.selected : t.chrome)
        .hover(s => s.bg(t.hover)).text_color(active ? t.foreground : t.muted)
        .on_click(() => run("layout.toggle", {id:"factory-dock"})).child(label);
    };
    return h_flex().size_full().items_center().px(9).gap(4).text_size(12).bg(t.chrome)
      .child(button("factory-dashboard", "Factory", "Ctrl Alt F"))
      .when(waiting.length > 0, el => el.child(div().flex_1()).child(
        div().id("factory-waiting").text_color(t.blocked).cursor_pointer().px(8)
          .on_click(() => run("terminal.peek", { terminal: waiting[0].address }))
          .child(waiting.length + " need attention")));
  }
}
