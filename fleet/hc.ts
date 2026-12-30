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
  address:string; name:string|null; cwd:string; labels:Record<string,string>;
};

type Results = {
  "server.status": { version: string };
  "terminal.run": { address: string };
  "terminal.get": Worker;
  "terminal.list": { terminals:Worker[] };
  "terminal.kill": Worker;
  "terminal.rm": unknown;
  "doc.get": { version:number; value:unknown };
  "doc.set": { version:number };
  "terminal.read": { text: string };
  "terminal.send": { turn: number; started?: boolean | null };
  "terminal.keys": unknown;
};

export class HcError extends Error {
  constructor(message: string, readonly kind?: string) {
    super(message);
  }
}

// One request per connection. Closing stdin lets hc exit after its reply.
export async function rpc<M extends keyof Results>(
  method: M, params: Record<string, unknown> = {},
): Promise<Results[M]> {
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const child = Bun.spawn(["hc", "connect"], {
    stdin: new Blob([request + "\n"]), stdout: "pipe", stderr: "pipe",
    timeout: 75_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  if (code !== 0 || !out.trim()) {
    throw new HcError("Cannot connect to hc. " + err.trim(),"connection");
  }
  const reply = JSON.parse(out);
  if (reply.id !== 1 || reply.jsonrpc !== "2.0") throw new HcError("Invalid reply from hc.");
  if (reply.error) throw new HcError(reply.error.message, reply.error.data?.kind);
  return reply.result;
}

export function blocked(t: Terminal) {
  return t.status?.state === "blocked" ||
    Object.values(t.records ?? {}).some(record => record.state === "blocked");
}

export async function deliver(
  terminal: string, name: string, text: string,
  call = rpc, sleep = Bun.sleep, now = Date.now, defer = false,
) {
  const target = { terminal, caller: process.env.HC_TERMINAL_ID };
  const deadline = now() + 300_000;
  const attach = "Open the terminal with hc attach " + name;
  let previousScreen: string | undefined;
  let quietSince = 0;
  let warned = false;

  async function get() {
    const t = await call("terminal.get", target);
    if (t.state !== "live" || t.status?.state === "error") {
      throw new Error("The agent stopped or reported an error. Check hc read " + name);
    }
    return t;
  }

  while (now() < deadline) {
    const t = await get();
    const state = t.status?.state;
    let ready = state === "idle" || state === "done";
    if (blocked(t)) {
      if (!warned) console.error("The agent needs your answer. " + attach);
      warned = true;
      previousScreen = undefined;
      ready = false;
    } else if (!state && !t.reported && !Object.keys(t.records ?? {}).length) {
      // For programs without status reports, wait for a stable screen.
      const { text: screen } = await call("terminal.read", { ...target, lines: 0 });
      if (screen !== previousScreen) quietSince = now();
      previousScreen = screen;
      ready = now() - quietSince >= 5000;
    } else {
      previousScreen = undefined;
    }
    if (!ready) {
      if (defer && (state || blocked(t) || t.reported || Object.keys(t.records ?? {}).length))
        throw new HcError("Terminal is not ready.","pending");
      await sleep(500);
      continue;
    }

    // A dialog can appear between startup and delivery.
    const before = await get();
    if (blocked(before) || before.status?.state !== state) continue;
    if (!state && (before.reported || Object.keys(before.records ?? {}).length)) continue;
    const start = now();
    let sent;
    try {
      sent = await call("terminal.send", { ...target, text, if: state === "idle" ? "idle" : undefined });
    } catch (error) {
      // hc can refuse before pasting even when Codex already reports idle.
      // Never resend on an ambiguous transport failure.
      if (error instanceof HcError && (
        error.kind === "blocked" || error.kind === "status_mismatch" ||
        error.message.includes("is still starting: its output has not settled")
      )) {
        if (defer) throw new HcError("Terminal is not ready.","pending");
        await sleep(500);
        continue;
      }
      throw error;
    }
    if (sent.started) return;
    await sleep(Math.max(0, 3000 - (now() - start)));
    const after = await get();
    if (blocked(after)) {
      console.error("The agent needs your answer. " + attach);
      return;
    }
    if (after.status?.state === "idle" && (after.turn ?? 0) === sent.turn) {
      await call("terminal.keys", { ...target, keys: ["enter"] });
      await sleep(1000);
      const retry = await get();
      if (blocked(retry)) console.error("The agent needs your answer. " + attach);
      else if (retry.status?.state === "idle" && (retry.turn ?? 0) === sent.turn) {
        throw new Error("The agent did not start. " + attach);
      }
    }
    return;
  }
  throw new Error("The agent was not ready in five minutes. No task was sent. " + attach);
}
