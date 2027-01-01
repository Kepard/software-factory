// Space labels use the ID on the remote core, without the desktop's machine prefix.
export function remoteTab(terminal, hosts, spaces) {
  const { address, labels, state } = terminal;
  if (state !== "live" || !labels?.fleet || labels["herdr.space"] || labels["factory.shown"]) return;
  const [machine, id, extra] = address.split("/");
  if (!machine || machine.startsWith("-") || !/^t[a-z0-9]+$/.test(id ?? "") || extra !== undefined) return;
  if (!hosts.some((h) => h.name === machine && h.layout === "ready")) return;
  const space = spaces.find((s) => s.machine === machine && s.name === "Factory · " + machine);
  const target = space ? space.id.slice(machine.length + 1) : "factory";
  return ["label", address, "herdr.space=" + target, "factory.shown=1"];
}
