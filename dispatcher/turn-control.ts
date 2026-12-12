import type { ChildProcess } from "node:child_process";
import type { SessionTurnRequest, SessionTurnResult } from "./session-driver.ts";

// Commands are scoped to a single request, never to an arbitrary PID or terminal.
const turns = new Map<string, { abort: AbortController; done: Promise<SessionTurnResult> }>();

export async function controlledTurn(parent: string, run: (req: SessionTurnRequest) => Promise<SessionTurnResult>, req: SessionTurnRequest) {
  const key = req.feedAs + ":" + parent;
  const abort = new AbortController();
  const done = run({ ...req, signal: abort.signal });
  turns.set(key, { abort, done });
  try {
    const result = await done;
    return abort.signal.aborted ? { ...result, cancelled: true, ok: false } : result;
  } finally {
    if (turns.get(key)?.abort === abort) turns.delete(key);
  }
}

export async function interruptTurn(parent: string, handle: string) {
  const target = turns.get(handle + ":" + parent);
  if (!target || target.abort.signal.aborted) return false;
  target.abort.abort();
  await target.done;
  return true;
}

export function listenForStop(child: ChildProcess, signal?: AbortSignal) {
  // A fast interrupt can close stdin before the prompt finishes writing.
  // The process exit (or spawn error) settles the turn.
  child.stdin?.on("error", () => {});
  if (!signal) return;
  const stop = () => {
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    timer.unref();
    child.once("close", () => clearTimeout(timer));
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  child.once("close", () => signal.removeEventListener("abort", stop));
}
