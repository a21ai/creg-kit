// 100% client-side CREG Sandbox host for Web (extracted from Twetch web/src/aichat/sandbox.ts).
// Executes the canonical zero-dependency engine.js inside an isolated Blob Web Worker
// (zero DOM, cookie, browser-storage or wallet access) with a hard timeout that
// terminates runaway scripts and restores the last clean workspace snapshot.
import { SANDBOX_ENGINE_SOURCE } from "./engine-source";

export { SANDBOX_ENGINE_SOURCE };

export interface ThreadSandboxState {
  cwd: string;
  dirs: string[];
  files: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_SYNC_BYTES = 512 * 1024;
const MAX_STAGED_BYTES = 2 * 1024 * 1024;

interface WorkerReply {
  id: number;
  result: Record<string, unknown>;
  snapshot?: Record<string, unknown>;
}

export function createWorkerBootstrap(engineSource: string = SANDBOX_ENGINE_SOURCE): string {
  return `
${engineSource}
const sb = globalThis.CregSandbox.createSandbox();
self.onmessage = function(ev) {
  const { id, op, payload } = ev.data || {};
  try {
    if (op === "importState") {
      sb.importState(payload);
      self.postMessage({ id, result: { ok: true }, snapshot: sb.exportState() });
      return;
    }
    if (op === "exportState") {
      const snap = sb.exportState();
      self.postMessage({ id, result: snap, snapshot: snap });
      return;
    }
    let result;
    if (op === "exec") result = sb.exec(payload.command, payload.cwd);
    else if (op === "readFile") result = sb.readFile(payload.path, payload.startLine, payload.endLine);
    else if (op === "writeFile") result = sb.writeFile(payload.path, payload.content, Boolean(payload.append));
    else if (op === "listFiles") result = sb.listFiles(payload.path);
    else result = { ok: false, error: "Unknown sandbox op: " + op };
    self.postMessage({ id, result, snapshot: sb.exportState() });
  } catch (err) {
    self.postMessage({ id, result: { exit_code: 1, ok: false, error: String((err && err.message) || err) } });
  }
};
`;
}

export class ClientSandboxHost {
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private lastSnapshot: Record<string, unknown> | null = null;
  private seq = 0;
  private stagedCounter = 0;
  private pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (typeof Worker === "undefined" || typeof Blob === "undefined") {
      throw new Error("Web Workers are unavailable in this runtime.");
    }
    const blob = new Blob([createWorkerBootstrap()], { type: "application/javascript" });
    this.workerUrl = URL.createObjectURL(blob);
    const w = new Worker(this.workerUrl);
    w.onmessage = (ev: MessageEvent<WorkerReply>) => {
      const { id, result, snapshot } = ev.data || {};
      if (snapshot) this.lastSnapshot = snapshot;
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve(result);
    };
    w.onerror = () => {
      this.resetWorker("Sandbox worker crashed and was restarted.");
    };
    this.worker = w;
    if (this.lastSnapshot) {
      w.postMessage({ id: ++this.seq, op: "importState", payload: this.lastSnapshot });
    }
    return w;
  }

  private resetWorker(reason: string): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve({ exit_code: 124, ok: false, stdout: "", stderr: reason, error: reason });
    }
  }

  private call(
    op: string,
    payload: Record<string, unknown>,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const w = this.ensureWorker();
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.resetWorker(`Command timed out after ${timeoutMs}ms`);
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      w.postMessage({ id, op, payload });
    });
  }

  exec(command: string, cwd?: string): Promise<Record<string, unknown>> {
    return this.call("exec", { command, cwd });
  }

  readFile(path: string, startLine?: number, endLine?: number): Promise<Record<string, unknown>> {
    return this.call("readFile", { path, startLine, endLine });
  }

  writeFile(path: string, content: string, append = false): Promise<Record<string, unknown>> {
    return this.call("writeFile", { path, content, append });
  }

  listFiles(path?: string): Promise<Record<string, unknown>> {
    return this.call("listFiles", { path });
  }

  /**
   * Auto-stage a bulky tool output (>10 KB) into `/workspace/tools/<tool>_<n>.json`
   * so LLM context stays lean while `sandbox_exec` can analyze the full raw dataset.
   */
  async stageToolOutput(toolName: string, rawJson: string): Promise<string | null> {
    if (rawJson.length > MAX_STAGED_BYTES) return null;
    try {
      this.stagedCounter += 1;
      const safe = toolName.replace(/[^a-zA-Z0-9_]/g, "_");
      const path = `/workspace/tools/${safe}_${this.stagedCounter}.json`;
      await this.writeFile(path, rawJson, false);
      return path;
    } catch {
      return null;
    }
  }

  async executeTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (name === "sandbox_exec") {
      return this.exec(
        typeof args.command === "string" ? args.command : "",
        typeof args.cwd === "string" ? args.cwd : undefined,
      );
    }
    if (name === "sandbox_read_file") {
      return this.readFile(
        typeof args.path === "string" ? args.path : "",
        typeof args.start_line === "number" ? args.start_line : undefined,
        typeof args.end_line === "number" ? args.end_line : undefined,
      );
    }
    if (name === "sandbox_write_file") {
      return this.writeFile(
        typeof args.path === "string" ? args.path : "",
        typeof args.content === "string" ? args.content : "",
        Boolean(args.append),
      );
    }
    if (name === "sandbox_list_files") {
      return this.listFiles(typeof args.path === "string" ? args.path : "/workspace");
    }
    return { ok: false, error: `Unknown sandbox tool: ${name}` };
  }

  async importState(state: ThreadSandboxState | null): Promise<void> {
    this.lastSnapshot = state ? (state as unknown as Record<string, unknown>) : null;
    if (!this.worker && !state) return;
    await this.call(
      "importState",
      (state ?? { cwd: "/workspace", dirs: ["/workspace"], files: {} }) as unknown as Record<
        string,
        unknown
      >,
    );
  }

  async exportState(): Promise<ThreadSandboxState | null> {
    if (!this.worker) return null;
    const raw = await this.call("exportState", {});
    const filesObj = (
      raw.files && typeof raw.files === "object" ? raw.files : {}
    ) as Record<string, string>;
    const entries = Object.entries(filesObj);
    if (entries.length === 0) return null;
    const kept: Record<string, string> = {};
    let bytes = 0;
    for (const [k, v] of entries) {
      const str = String(v ?? "");
      if (bytes + str.length > MAX_SYNC_BYTES) continue;
      kept[k] = str;
      bytes += str.length;
    }
    if (Object.keys(kept).length === 0) return null;
    return {
      cwd: typeof raw.cwd === "string" ? raw.cwd : "/workspace",
      dirs: Array.isArray(raw.dirs) ? raw.dirs.map(String) : ["/workspace"],
      files: kept,
    };
  }

  dispose(): void {
    this.resetWorker("Sandbox disposed.");
    this.lastSnapshot = null;
  }
}

export function createSandboxHost(): ClientSandboxHost {
  return new ClientSandboxHost();
}

/** Canonical OpenAI-format tool definitions for the 4 sandbox compute tools. */
export const SANDBOX_TOOL_SCHEMAS = [
  {
    type: "function" as const,
    function: {
      name: "sandbox_exec",
      description:
        "Run a command in the isolated virtual /workspace shell. Supports node/js (with fs, path, Math, JSON), jq, grep, sort, uniq, wc, head, tail, cut, sed, find, cat, ls, mkdir, rm, calc/bc. Use this to analyze large staged JSON files in /workspace/tools/ (PnL, UTXO histograms, floor spreads, fee math).",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell or node/jq command to run." },
          cwd: { type: "string", description: "Optional working directory (default /workspace)." },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "sandbox_read_file",
      description: "Read a file (or line range) from /workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          start_line: { type: "integer" },
          end_line: { type: "integer" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "sandbox_write_file",
      description: "Write or append a file inside /workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
          append: { type: "boolean" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "sandbox_list_files",
      description: "List files in /workspace or a subdirectory.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
        },
      },
    },
  },
] as const;
