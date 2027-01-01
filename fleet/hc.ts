type Status = { state: string; msg?: string };
export type Terminal = {
  state: string;
  status?: Status | null;
  records?: Record<string, Status>;
  turn?: number;
  reported?: boolean;
  status_ms?: number | null;
  exit_code?: number | null;
  reason?: string | null;
  parent?: string | null;
  created_ms?: number;
};
export type Worker = Terminal & {
  address: string;
  name: string | null;
  cwd: string;
  labels: Record<string, string>;
};

type Results = {
  "server.status": { version: string };
  "terminal.get": Worker;
  "terminal.list": { terminals: Worker[] };
  "terminal.label": unknown;
  "terminal.kill": Worker;
  "terminal.rm": unknown;
  "terminal.read": { text: string };
  "terminal.send": { turn: number; started?: boolean | null };
  "doc.get": { version: number; value: unknown };
  "doc.set": { version: number };
};

export class HcError extends Error {
  constructor(message: string, readonly kind?: string) {
    super(message);
  }
}

export async function rpc<M extends keyof Results>(
  method: M,
  params: Record<string, unknown> = {},
): Promise<Results[M]> {
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const child = Bun.spawn(["hc", "connect"], {
    stdin: new Blob([request + "\n"]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 75_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0 || !out.trim()) {
    throw new HcError("Cannot connect to hc. " + err.trim(), "connection");
  }
  const reply = JSON.parse(out);
  if (reply.id !== 1 || reply.jsonrpc !== "2.0") throw new HcError("Invalid reply from hc.");
  if (reply.error) throw new HcError(reply.error.message, reply.error.data?.kind);
  return reply.result;
}

export async function hcCli(args: string[], input?: Buffer, timeout = 75_000): Promise<Buffer> {
  const child = Bun.spawn(["hc", ...args], {
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new HcError("hc " + args[0] + " failed: " + (err.trim() || "exit " + code));
  }
  return Buffer.from(out);
}

export async function connectedMachines(): Promise<string[]> {
  try {
    const out = (await hcCli(["machine", "ls"], undefined, 10_000)).toString("utf8");
    const parsed = JSON.parse(out) as { machines?: { name: string; state: string }[] };
    return (parsed.machines ?? [])
      .filter((m) => m.state === "connected")
      .map((m) => m.name);
  } catch {
    return [];
  }
}

export function isBlocked(t: Terminal) {
  return (
    t.status?.state === "blocked" ||
    Object.values(t.records ?? {}).some((record) => record.state === "blocked")
  );
}

export async function launchTemplate(opts: {
  name: string;
  cwd: string;
  template: string;
  prompt: string;
  labels: Record<string, string>;
  machine?: string;
}) {
  const args = [
    "run", "--bg", "--json", "--outlive-parent",
    "--name", opts.name,
    "--cwd", opts.cwd,
  ];
  if (opts.machine) args.push("--on", opts.machine);
  for (const [k, v] of Object.entries(opts.labels)) args.push("--label", `${k}=${v}`);
  args.push("--", opts.template, opts.prompt);
  const raw = (await hcCli(args, undefined, 90_000)).toString("utf8");
  const result = JSON.parse(raw) as { address: string; first_message?: { sent: boolean; reason?: string } };
  if (!result.address) throw new HcError("hc run returned no terminal address.");
  if (result.first_message && !result.first_message.sent) {
    console.warn(
      "First message not delivered to " + result.address +
      " (" + (result.first_message.reason ?? "check terminal") + "). Inspect with hc read " + result.address,
    );
  }
  return result.address;
}

export async function sendText(terminal: string, text: string) {
  await rpc("terminal.send", { terminal, text });
}

export async function stopTerminal(terminal: string) {
  try {
    const info = await rpc("terminal.get", { terminal });
    if (info.state === "live") await rpc("terminal.kill", { terminal });
  } catch {
    return;
  }
  for (let i = 0; i < 40; i++) {
    try {
      if ((await rpc("terminal.get", { terminal })).state === "finished") return;
    } catch {
      return;
    }
    await Bun.sleep(100);
  }
}
