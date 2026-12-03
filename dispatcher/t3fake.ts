// Test double for the t3 CLI: answers the same JSON the real 0.1.7 CLI prints, from in-memory threads.
import type { T3Exec } from "./t3.ts";

export interface FakeThread {
  threadId: string;
  projectId: string;
  title: string;
  status: string;
  runOrdinal: number;
  provider: string;
  model: string;
  cwd: string;
  messages: Array<{ role: string; runId: string; text: string }>;
}

export class FakeT3 {
  readonly threads = new Map<string, FakeThread>();
  readonly calls: string[][] = [];
  readonly projects = new Set<string>();
  /** Status a new run gets right after start (e.g. "failed" to simulate a provider that cannot start). */
  startStatus = "running";
  startReply = "";
  unreachable = false;
  private n = 0;

  runId(t: FakeThread): string {
    return `run:thread:${encodeURIComponent(t.threadId)}:ordinal:${t.runOrdinal}`;
  }

  /** Ends the thread's current run with an assistant message. */
  finish(threadId: string, text: string, status = "completed"): void {
    const t = this.threads.get(threadId)!;
    t.messages.push({ role: "assistant", runId: this.runId(t), text });
    t.status = status;
  }

  showJson(t: FakeThread): string {
    return JSON.stringify({
      thread: {
        threadId: t.threadId,
        projectId: t.projectId,
        title: t.title,
        link: `https://app.t3.codes/threads/env-1/${encodeURIComponent(t.threadId)}`,
        createdBy: "agent",
        status: t.status,
        latestRunId: this.runId(t),
        activeRunId: ["running", "starting", "queued", "preparing"].includes(t.status) ? this.runId(t) : null,
        providerInstanceId: t.provider,
        model: t.model,
        runtimeMode: "full-access",
        interactionMode: "default",
        worktreePath: null,
        pendingRequestCount: t.status === "waiting" ? 1 : 0,
        createdAt: "2026-12-02T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:01.000Z",
      },
      messages: t.messages,
    });
  }

  readonly exec: T3Exec = async (args, opts = {}) => {
    this.calls.push([...args]);
    if (this.unreachable) return { code: 1, stdout: "", stderr: "No running T3 Code server uses /home/x/.t3. Start T3 Code, then retry." };
    const [a, b] = args;
    if (a === "project" && b === "add") {
      const path = args[args.length - 1]!;
      if (this.projects.has(path)) return { code: 1, stdout: "", stderr: `[19:36:54.512] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for '${path}'.\n    at file:///t3:1:1` };
      this.projects.add(path);
      return { code: 0, stdout: `Added project proj-${this.projects.size} (x) at ${path}.\n`, stderr: "" };
    }
    if (a === "thread" && b === "start") {
      const flag = (f: string) => args[args.indexOf(f) + 1]!;
      const t: FakeThread = {
        threadId: `mcp:t${++this.n}`,
        projectId: "proj-1",
        title: flag("--title"),
        status: this.startStatus,
        runOrdinal: 1,
        provider: flag("--provider"),
        model: flag("--model"),
        cwd: args[args.length - 2]!,
        messages: [{ role: "user", runId: "", text: opts.input ?? "" }],
      };
      t.messages[0]!.runId = this.runId(t);
      if (this.startReply) t.messages.push({ role: "assistant", runId: this.runId(t), text: this.startReply });
      this.threads.set(t.threadId, t);
      return { code: 0, stdout: JSON.stringify({ threadId: t.threadId, projectId: t.projectId, runId: this.runId(t) }), stderr: "" };
    }
    if (a === "thread" && b === "send") {
      const t = this.threads.get(args[args.length - 2]!);
      if (!t) return { code: 1, stdout: "", stderr: "No thread" };
      t.runOrdinal += 1;
      t.status = "running";
      t.messages.push({ role: "user", runId: this.runId(t), text: opts.input ?? "" });
      return { code: 0, stdout: JSON.stringify({ threadId: t.threadId, runId: this.runId(t), status: "starting", delivery: "started" }), stderr: "" };
    }
    if (a === "thread" && b === "show") {
      const t = this.threads.get(args[args.length - 1]!);
      if (!t) return { code: 1, stdout: "", stderr: "Thread not found" };
      return { code: 0, stdout: this.showJson(t), stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `fake t3: unsupported ${args.join(" ")}` };
  };
}
