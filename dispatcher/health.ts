import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { stateDir } from "./herdr.ts";

// SQLite releases the exclusive writer lock even on SIGKILL. Keep this separate from the feed DB.
export function claimDispatcher(root = stateDir()) {
  mkdirSync(root, { recursive: true });
  const lock = new DatabaseSync(resolve(root, "dispatcher-lock.db"));
  try { lock.exec("BEGIN IMMEDIATE"); }
  catch (error) {
    lock.close();
    if (String(error).includes("locked")) throw new Error("A dispatcher already owns this state directory. Stop it before launching another.");
    throw error;
  }
  const file = resolve(root, "dispatcher-live.json");
  return {
    beat(mode: "online" | "dry" | "connecting") {
      writeFileSync(file + ".tmp", JSON.stringify({ mode, at: Date.now(), pid: process.pid }), { mode: 0o600 });
      renameSync(file + ".tmp", file);
    },
    close() {
      try { rmSync(file, { force: true }); } finally { lock.close(); }
    },
  };
}

export function dispatcherStatus(root = stateDir()): "online" | "dry" | "connecting" | "offline" {
  try {
    const { mode, at, pid } = JSON.parse(readFileSync(resolve(root, "dispatcher-live.json"), "utf8"));
    if (!Number.isFinite(at) || Date.now() - at > 35_000 || !Number.isSafeInteger(pid) || pid < 1) return "offline";
    process.kill(pid, 0);
    if (mode === "online" || mode === "dry" || mode === "connecting") return mode;
  } catch { /* Missing heartbeat or the process exited. */ }
  return "offline";
}
