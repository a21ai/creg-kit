// Bitter-Lesson Creg Agent Engine Store (zero runtime dependencies).
// Extracted from Twetch web/src/aichat/store.ts and generalized for Ordinals Wallet & Twetch.
//
// Features:
// - Optimistic user + assistant streaming with 50ms paint batching
// - Bounded multi-round tool loop (MAX_TOOL_ROUNDS = 24 + wrap-up round)
// - Free progressive tool-pack unlocking (`unlockPacks`, 0 round cost)
// - Parallel `Promise.all` tool execution
// - Automatic `>10 KB` tool output staging into `/workspace/tools/<tool>_<n>.json`
// - Prompt-cache-friendly pruning of stale bulky tool payloads after round 2
// - Auto-compaction at 70% context / 48k tokens
// - Auto-titling after first exchange
// - Abort / stop, edit-and-fork, regenerate
// - Cross-tab BroadcastChannel sync + IndexedDB durability
// - Watt v0.11.0-ready chronological telemetry event hooks
import {
  ClientSandboxHost,
  SANDBOX_TOOL_SCHEMAS,
  createSandboxHost,
} from "../../sandbox/src/index";
import { CregGatewayClient, GatewayError } from "./client";
import { CregLocalDb, type CregPrefs } from "./storage";
import type {
  AiModel,
  AttachedFile,
  AttachedImage,
  ChatMessage,
  CregAccount,
  CregTelemetryEvent,
  CregTurnTrace,
  ThinkingLevel,
  ThreadDoc,
  ToolCallRecord,
  ToolDefinition,
  ToolRunOutput,
} from "./types";

export const MAX_TOOL_ROUNDS = 24;
export const MAX_FREE_PACK_ROUNDS = 4;
export const MAX_INLINE_TOOL_BYTES = 10_000;
const PAINT_MS = 50;
const COMPACT_TOKEN_THRESHOLD = 48_000;

export interface CregToolRuntime<
  TAction = Record<string, unknown>,
  TExtra = Record<string, unknown>,
> {
  /** Base system prompt (dynamically enriched with wallet/context summary). */
  getSystemPrompt: () => string;
  /** Always-loaded core tools (lean Bitter-Lesson core). */
  getCoreTools: () => ToolDefinition[];
  /** Lazy-loaded tool packs keyed by pack name (e.g. `market`, `wallet_utxo`, `tokens`, `actions`, `sandbox`). */
  getPackTools: (packName: string) => ToolDefinition[];
  /** Human-readable running summary shown in the worklog pill while executing. */
  summarizeTool: (name: string, args: Record<string, unknown>) => { summary: string; detail?: string };
  /** Execute a single non-sandbox tool call. */
  executeTool: (
    name: string,
    args: Record<string, unknown>,
    ctx: {
      threadId: string;
      sandbox: ClientSandboxHost;
      signal: AbortSignal;
    },
  ) => Promise<ToolRunOutput<TAction, TExtra>>;
  /** Merge tool `extras` onto an assistant message (e.g. appending inscription/collection cards). */
  mergeExtras?: (existing: TExtra | undefined, incoming: Partial<TExtra>) => TExtra;
}

export interface CregStoreConfig<
  TAction = Record<string, unknown>,
  TExtra = Record<string, unknown>,
> {
  surface: string;
  dbName: string;
  broadcastChannelName?: string;
  client: CregGatewayClient;
  tools: CregToolRuntime<TAction, TExtra>;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingLevel;
  fallbackModels?: AiModel[];
  sandbox?: ClientSandboxHost;
  getEntityId?: () => string;
  onTelemetryEvent?: (event: CregTelemetryEvent) => void;
  onTurnComplete?: (trace: CregTurnTrace) => void;
  onToast?: (kind: "info" | "error" | "success", message: string) => void;
}

export interface CregState<
  TAction = Record<string, unknown>,
  TExtra = Record<string, unknown>,
> {
  ready: boolean;
  threads: ThreadDoc<TAction, TExtra>[];
  activeThreadId: string | null;
  runningThreadIds: Record<string, boolean>;
  models: AiModel[];
  selectedModel: string;
  thinkingLevel: ThinkingLevel;
  nitro: boolean;
  favorites: string[];
  account: CregAccount | null;
  error: string | null;
}

type Listener = () => void;

function uid(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function makeTitleFromPrompt(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "New chat";
  return clean.length > 52 ? `${clean.slice(0, 51)}…` : clean;
}

function safeJsonParse(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function formatWireUserContent(msg: ChatMessage<unknown, unknown>): unknown {
  let text = msg.content;
  if (msg.files && msg.files.length > 0) {
    const fileBlocks = msg.files
      .map((f) => `<file name="${f.name.replace(/"/g, "'")}">\n${f.text}\n</file>`)
      .join("\n\n");
    text = text ? `${text}\n\n${fileBlocks}` : fileBlocks;
  }
  if (msg.images && msg.images.length > 0) {
    const parts: unknown[] = [];
    if (text) parts.push({ type: "text", text });
    for (const img of msg.images) {
      parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
    }
    return parts;
  }
  return text;
}

export class CregStore<
  TAction = Record<string, unknown>,
  TExtra = Record<string, unknown>,
> {
  private state: CregState<TAction, TExtra>;
  private readonly listeners = new Set<Listener>();
  private readonly cfg: CregStoreConfig<TAction, TExtra>;
  private readonly db: CregLocalDb<TAction, TExtra>;
  private readonly sandbox: ClientSandboxHost;
  private readonly aborts = new Map<string, AbortController>();
  private channel: BroadcastChannel | null = null;
  private paintTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(cfg: CregStoreConfig<TAction, TExtra>) {
    this.cfg = cfg;
    this.db = new CregLocalDb<TAction, TExtra>(cfg.dbName);
    this.sandbox = cfg.sandbox ?? createSandboxHost();
    const initialModels = cfg.fallbackModels ?? [];
    const defaultModel =
      cfg.defaultModel ??
      initialModels.find((m) => m.default)?.id ??
      initialModels[0]?.id ??
      "deepseek/deepseek-v4.1-flash-1017";

    this.state = {
      ready: false,
      threads: [],
      activeThreadId: null,
      runningThreadIds: {},
      models: initialModels,
      selectedModel: defaultModel,
      thinkingLevel: cfg.defaultThinkingLevel ?? "medium",
      nitro: false,
      favorites: [defaultModel],
      account: null,
      error: null,
    };

    if (typeof BroadcastChannel !== "undefined" && cfg.broadcastChannelName) {
      try {
        this.channel = new BroadcastChannel(cfg.broadcastChannelName);
        this.channel.onmessage = () => {
          void this.reloadThreadsFromDb();
        };
      } catch {
        this.channel = null;
      }
    }
  }

  getState = (): CregState<TAction, TExtra> => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emitNow(): void {
    if (this.paintTimer) {
      clearTimeout(this.paintTimer);
      this.paintTimer = null;
    }
    for (const l of this.listeners) l();
  }

  private emitBatched(): void {
    if (this.paintTimer) return;
    this.paintTimer = setTimeout(() => {
      this.paintTimer = null;
      for (const l of this.listeners) l();
    }, PAINT_MS);
  }

  private setState(partial: Partial<CregState<TAction, TExtra>>, batched = false): void {
    this.state = { ...this.state, ...partial };
    if (batched) this.emitBatched();
    else this.emitNow();
  }

  private emitTelemetry(partial: Omit<CregTelemetryEvent, "surface" | "ts_ms" | "entity_id">): void {
    const ev: CregTelemetryEvent = {
      surface: this.cfg.surface,
      entity_id: this.cfg.getEntityId?.() ?? "guest",
      ts_ms: Date.now(),
      ...partial,
    };
    this.cfg.onTelemetryEvent?.(ev);
    void this.cfg.client.postEvent(ev);
  }

  async init(): Promise<void> {
    const [threads, prefs] = await Promise.all([this.db.listThreads(), this.db.getPrefs()]);
    const selectedModel = prefs.model || this.state.selectedModel;
    this.setState({
      ready: true,
      threads,
      activeThreadId: this.state.activeThreadId ?? threads[0]?.id ?? null,
      selectedModel,
      thinkingLevel: prefs.thinkingLevel ?? this.state.thinkingLevel,
      nitro: Boolean(prefs.nitro),
      favorites: prefs.favorites?.length ? prefs.favorites : this.state.favorites,
    });
    void Promise.all([this.refreshModels(), this.refreshAccount()]);
  }

  private async reloadThreadsFromDb(): Promise<void> {
    const threads = await this.db.listThreads();
    this.setState({ threads });
  }

  async refreshModels(): Promise<void> {
    try {
      const { models } = await this.cfg.client.models();
      if (models.length > 0) {
        const hasSelected = models.some((m) => m.id === this.state.selectedModel);
        const def = models.find((m) => m.default)?.id ?? models[0].id;
        this.setState({
          models,
          selectedModel: hasSelected ? this.state.selectedModel : def,
        });
      }
    } catch {
      // keep fallbackModels
    }
  }

  async refreshAccount(): Promise<void> {
    try {
      const account = await this.cfg.client.account();
      this.setState({ account });
    } catch {
      // non-fatal
    }
  }

  private savePrefs(next: Partial<CregPrefs>): void {
    const prefs: CregPrefs = {
      model: next.model ?? this.state.selectedModel,
      thinkingLevel: next.thinkingLevel ?? this.state.thinkingLevel,
      nitro: next.nitro ?? this.state.nitro,
      favorites: next.favorites ?? this.state.favorites,
    };
    void this.db.setPrefs(prefs);
  }

  setModel(modelId: string): void {
    this.setState({ selectedModel: modelId });
    this.savePrefs({ model: modelId });
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.setState({ thinkingLevel: level });
    this.savePrefs({ thinkingLevel: level });
  }

  setNitro(nitro: boolean): void {
    this.setState({ nitro });
    this.savePrefs({ nitro });
  }

  toggleFavoriteModel(modelId: string): void {
    const cur = this.state.favorites;
    const next = cur.includes(modelId) ? cur.filter((id) => id !== modelId) : [...cur, modelId];
    this.setState({ favorites: next });
    this.savePrefs({ favorites: next });
  }

  createThread(initialTitle = "New chat"): ThreadDoc<TAction, TExtra> {
    const now = Date.now();
    const doc: ThreadDoc<TAction, TExtra> = {
      id: uid("t"),
      title: initialTitle,
      createdMs: now,
      updatedMs: now,
      model: this.state.selectedModel,
      messages: [],
      unlockedPacks: [],
    };
    const threads = [doc, ...this.state.threads];
    this.setState({ threads, activeThreadId: doc.id, error: null });
    void this.persistThread(doc);
    return doc;
  }

  selectThread(threadId: string | null): void {
    this.setState({ activeThreadId: threadId, error: null });
    const doc = threadId ? this.state.threads.find((t) => t.id === threadId) : null;
    if (doc?.sandbox) {
      void this.sandbox.importState(doc.sandbox).catch(() => {});
    }
  }

  async renameThread(threadId: string, title: string): Promise<void> {
    const clean = title.trim();
    if (!clean) return;
    await this.updateThread(threadId, (t) => ({ ...t, title: clean, updatedMs: Date.now() }));
  }

  async deleteThread(threadId: string): Promise<void> {
    this.stop(threadId);
    const threads = this.state.threads.filter((t) => t.id !== threadId);
    const activeThreadId =
      this.state.activeThreadId === threadId ? (threads[0]?.id ?? null) : this.state.activeThreadId;
    this.setState({ threads, activeThreadId });
    await this.db.deleteThread(threadId);
    this.channel?.postMessage({ type: "sync" });
  }

  async clearAllThreads(): Promise<void> {
    for (const id of [...this.aborts.keys()]) this.stop(id);
    this.setState({ threads: [], activeThreadId: null });
    await this.db.clearThreads();
    this.channel?.postMessage({ type: "sync" });
  }

  stop(threadId?: string): void {
    const id = threadId ?? this.state.activeThreadId;
    if (!id) return;
    const ac = this.aborts.get(id);
    if (ac) {
      ac.abort();
      this.aborts.delete(id);
    }
    if (this.state.runningThreadIds[id]) {
      const nextRunning = { ...this.state.runningThreadIds };
      delete nextRunning[id];
      this.setState({ runningThreadIds: nextRunning });
    }
  }

  reportFeedback(threadId: string, helpful: boolean, note?: string): void {
    this.emitTelemetry({
      subject: `creg:${threadId}`,
      kind: helpful ? "chat_feedback_helpful" : "chat_data_error",
      model: this.state.selectedModel,
      ok: helpful,
      note: note?.slice(0, 280),
    });
    this.cfg.onToast?.("info", helpful ? "Marked helpful" : "Feedback sent to improve Creg");
  }

  reportActionLifecycle(params: {
    threadId: string;
    kind: "psbt_built" | "psbt_signed" | "tx_broadcast" | "action_cancelled";
    actionKind: string;
    valueSats?: number;
    ok?: boolean;
    note?: string;
  }): void {
    this.emitTelemetry({
      subject: `creg:${params.threadId}`,
      kind: params.kind,
      action_kind: params.actionKind,
      value_sats: params.valueSats,
      ok: params.ok,
      note: params.note,
    });
  }

  async send(
    text: string,
    opts?: {
      threadId?: string;
      images?: AttachedImage[];
      files?: AttachedFile[];
    },
  ): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed && !(opts?.images?.length || opts?.files?.length)) return;

    let thread =
      (opts?.threadId
        ? this.state.threads.find((t) => t.id === opts.threadId)
        : this.state.activeThreadId
          ? this.state.threads.find((t) => t.id === this.state.activeThreadId)
          : null) ?? null;

    if (!thread) {
      thread = this.createThread(makeTitleFromPrompt(trimmed));
    }

    if (this.state.runningThreadIds[thread.id]) {
      this.stop(thread.id);
    }

    // Handle `/compact` slash command locally.
    if (trimmed === "/compact") {
      await this.compactThread(thread.id);
      return;
    }

    const now = Date.now();
    const userMsg: ChatMessage<TAction, TExtra> = {
      id: uid("u"),
      role: "user",
      content: trimmed,
      createdMs: now,
      ...(opts?.images?.length ? { images: opts.images } : {}),
      ...(opts?.files?.length ? { files: opts.files } : {}),
    };

    const isFirst = thread.messages.length === 0;
    await this.updateThread(thread.id, (t) => ({
      ...t,
      title: isFirst && t.title === "New chat" ? makeTitleFromPrompt(trimmed) : t.title,
      updatedMs: now,
      messages: [...t.messages, userMsg],
    }));

    this.emitTelemetry({
      subject: `creg:${thread.id}`,
      kind: "chat_prompt",
      model: this.state.selectedModel,
    });

    await this.runAssistantTurn(thread.id);
  }

  async editAndFork(threadId: string, messageId: string, newContent: string): Promise<void> {
    const thread = this.state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const idx = thread.messages.findIndex((m) => m.id === messageId);
    if (idx < 0) return;
    this.stop(threadId);
    const trimmed = newContent.trim();
    if (!trimmed) return;
    const edited: ChatMessage<TAction, TExtra> = {
      ...thread.messages[idx],
      content: trimmed,
      createdMs: Date.now(),
    };
    await this.updateThread(threadId, (t) => ({
      ...t,
      updatedMs: Date.now(),
      messages: [...t.messages.slice(0, idx), edited],
    }));
    await this.runAssistantTurn(threadId);
  }

  async regenerate(threadId: string, assistantMessageId?: string): Promise<void> {
    const thread = this.state.threads.find((t) => t.id === threadId);
    if (!thread || thread.messages.length === 0) return;
    this.stop(threadId);
    let cut = thread.messages.length;
    if (assistantMessageId) {
      const idx = thread.messages.findIndex((m) => m.id === assistantMessageId);
      if (idx >= 0) cut = idx;
    } else if (thread.messages[thread.messages.length - 1].role === "assistant") {
      cut = thread.messages.length - 1;
    }
    await this.updateThread(threadId, (t) => ({
      ...t,
      updatedMs: Date.now(),
      messages: t.messages.slice(0, cut),
    }));
    await this.runAssistantTurn(threadId);
  }

  async compactThread(threadId: string): Promise<void> {
    const thread = this.state.threads.find((t) => t.id === threadId);
    if (!thread || thread.messages.length < 4) {
      this.cfg.onToast?.("info", "Nothing to compact yet.");
      return;
    }
    const keepRecent = 4;
    const toSummarize = thread.messages.slice(0, -keepRecent);
    const lastSummarized = toSummarize[toSummarize.length - 1];
    const transcript = toSummarize
      .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 1200)}`)
      .join("\n\n");

    let summary = "";
    try {
      for await (const ev of this.cfg.client.chat({
        model: this.state.selectedModel,
        messages: [
          {
            role: "system",
            content:
              "Summarize the prior conversation concisely for future turns. Preserve exact inscription IDs, collection slugs, addresses, satoshi amounts, UTXOs, and user preferences.",
          },
          { role: "user", content: transcript },
        ],
        maxTokens: 600,
      })) {
        if (ev.kind === "text") summary += ev.text;
      }
      if (summary.trim()) {
        await this.updateThread(threadId, (t) => ({
          ...t,
          compaction: {
            summary: summary.trim(),
            throughMessageId: lastSummarized.id,
            compactedMs: Date.now(),
          },
          updatedMs: Date.now(),
        }));
        this.cfg.onToast?.("success", "Thread compacted.");
      }
    } catch (err) {
      this.cfg.onToast?.("error", err instanceof Error ? err.message : "Compaction failed");
    }
  }

  private async runAssistantTurn(threadId: string): Promise<void> {
    const thread0 = this.state.threads.find((t) => t.id === threadId);
    if (!thread0) return;

    // Auto-compact if previous prompt tokens exceeded threshold.
    const modelMeta = this.state.models.find((m) => m.id === this.state.selectedModel);
    const ctxLimit = modelMeta?.contextLength ?? 128_000;
    const compactLimit = Math.min(COMPACT_TOKEN_THRESHOLD, Math.floor(ctxLimit * 0.7));
    if ((thread0.lastPromptTokens ?? 0) > compactLimit && thread0.messages.length > 8) {
      await this.compactThread(threadId);
    }

    const thread = this.state.threads.find((t) => t.id === threadId);
    if (!thread) return;

    if (thread.sandbox) {
      await this.sandbox.importState(thread.sandbox).catch(() => {});
    }

    const ac = new AbortController();
    this.aborts.set(threadId, ac);
    this.setState({
      runningThreadIds: { ...this.state.runningThreadIds, [threadId]: true },
      error: null,
    });

    const assistantId = uid("a");
    const turnStartedMs = Date.now();
    const assistantMsg: ChatMessage<TAction, TExtra> = {
      id: assistantId,
      role: "assistant",
      content: "",
      createdMs: turnStartedMs,
      model: this.state.selectedModel,
      status: "running",
      toolCalls: [],
      citations: [],
      actions: [],
    };

    await this.updateThread(
      threadId,
      (t) => ({
        ...t,
        model: this.state.selectedModel,
        updatedMs: turnStartedMs,
        messages: [...t.messages, assistantMsg],
      }),
      false,
    );

    const unlockedPacks = new Set<string>(thread.unlockedPacks ?? []);
    const wireMessages = this.buildWireHistory(thread);

    let toolRoundsUsed = 0;
    let freePackRoundsUsed = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalCostSats = 0;
    let totalCostUsd = 0;
    let lastRequestId: string | null = null;

    const patchAssistant = (
      mutator: (m: ChatMessage<TAction, TExtra>) => ChatMessage<TAction, TExtra>,
      batched = true,
    ) => {
      const threads = this.state.threads.map((t) => {
        if (t.id !== threadId) return t;
        return {
          ...t,
          updatedMs: Date.now(),
          messages: t.messages.map((m) => (m.id === assistantId ? mutator(m) : m)),
        };
      });
      this.setState({ threads }, batched);
    };

    let lastIntermediateText = "";

    try {
      for (;;) {
        const isWrapUp = toolRoundsUsed >= MAX_TOOL_ROUNDS;
        const activeTools = isWrapUp ? [] : this.collectActiveTools(unlockedPacks);
        if (isWrapUp) {
          wireMessages.push({
            role: "user",
            content:
              "[System note: tool round budget reached — do not attempt any more tool calls. Write your final answer now in clear plain Markdown using the data already gathered.]",
          });
        }

        let roundText = "";
        let roundReasoning = "";
        const pendingToolCalls = new Map<
          number,
          { id: string; name: string; arguments: string }
        >();

        for await (const ev of this.cfg.client.chat({
          model: this.state.selectedModel,
          messages: wireMessages,
          tools: activeTools,
          thinkingLevel: this.state.thinkingLevel,
          nitro: this.state.nitro,
          signal: ac.signal,
        })) {
          if (ev.kind === "text") {
            roundText += ev.text;
            patchAssistant((m) => ({
              ...m,
              content: roundText,
              ...(m.reasoningStartedMs && !m.reasoningDurationMs
                ? { reasoningDurationMs: Date.now() - m.reasoningStartedMs }
                : {}),
            }));
          } else if (ev.kind === "reasoning") {
            roundReasoning += ev.text;
            patchAssistant((m) => ({
              ...m,
              reasoning: (m.reasoning ?? "") + ev.text,
              reasoningStartedMs: m.reasoningStartedMs ?? Date.now(),
            }));
          } else if (ev.kind === "tool_call") {
            const cur = pendingToolCalls.get(ev.index) ?? {
              id: ev.id ?? uid("tc"),
              name: "",
              arguments: "",
            };
            if (ev.id) cur.id = ev.id;
            if (ev.name) cur.name += ev.name;
            if (ev.argumentsDelta) cur.arguments += ev.argumentsDelta;
            pendingToolCalls.set(ev.index, cur);
          } else if (ev.kind === "citation") {
            patchAssistant((m) => {
              const prev = m.citations ?? [];
              if (prev.some((c) => c.url === ev.citation.url)) return m;
              return { ...m, citations: [...prev, ev.citation] };
            });
          } else if (ev.kind === "image") {
            patchAssistant((m) => ({
              ...m,
              generatedImages: [...(m.generatedImages ?? []), ev.url],
            }));
          } else if (ev.kind === "usage") {
            totalPromptTokens = ev.cost.promptTokens || totalPromptTokens;
            totalCompletionTokens += ev.cost.completionTokens;
            totalCostSats += ev.cost.costSats;
            totalCostUsd += ev.cost.costUsd;
            if (ev.requestId) lastRequestId = ev.requestId;
          } else if (ev.kind === "error") {
            throw new GatewayError(502, ev.message);
          }
        }

        const calls = [...pendingToolCalls.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, c]) => c)
          .filter((c) => c.name.length > 0);

        if (calls.length === 0 || isWrapUp) {
          if (!roundText.trim() && lastIntermediateText.trim()) {
            patchAssistant((m) => ({
              ...m,
              content: lastIntermediateText.trim(),
            }));
          }
          break;
        }

        // Intermediate narration emitted before tool calls belongs in the
        // collapsible reasoning block so multi-round narration never smashes
        // into the final Markdown answer without newlines.
        if (roundText.trim()) {
          lastIntermediateText = roundText;
          const note = roundText.trim();
          patchAssistant((m) => ({
            ...m,
            content: "",
            reasoning: m.reasoning ? `${m.reasoning}\n\n${note}` : note,
            reasoningStartedMs: m.reasoningStartedMs ?? turnStartedMs,
          }));
        }

        // Push assistant tool_calls turn onto wire history.
        wireMessages.push({
          role: "assistant",
          content: roundText || null,
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: c.arguments || "{}" },
          })),
        });

        // Mark all calls running in the worklog immediately.
        const runningRecords: ToolCallRecord[] = calls.map((c) => {
          const parsedArgs = safeJsonParse(c.arguments);
          const { summary, detail } = this.summarizeAnyTool(c.name, parsedArgs);
          return {
            id: c.id,
            name: c.name,
            summary,
            detail,
            args: Object.keys(parsedArgs).length > 0 ? parsedArgs : undefined,
            status: "running",
            startedMs: Date.now(),
          };
        });
        patchAssistant(
          (m) => ({
            ...m,
            toolCalls: [...(m.toolCalls ?? []), ...runningRecords],
          }),
          false,
        );

        // Execute all tool calls in this round in parallel.
        const results = await Promise.all(
          calls.map(async (c, idx) => {
            const started = runningRecords[idx].startedMs;
            const parsedArgs = safeJsonParse(c.arguments);
            try {
              const out = await this.dispatchTool(c.name, parsedArgs, threadId, ac.signal);
              const durationMs = Date.now() - started;

              // Auto-stage bulky outputs (>10 KB) into `/workspace/tools/` so context stays crisp!
              const rawContent =
                typeof out.content === "string" ? out.content : JSON.stringify(out.content);
              let wireContent = rawContent;
              let stagedPath: string | undefined;
              if (
                rawContent.length > MAX_INLINE_TOOL_BYTES &&
                !c.name.startsWith("sandbox_")
              ) {
                const staged = await this.sandbox.stageToolOutput(c.name, rawContent);
                if (staged) {
                  stagedPath = staged;
                  unlockedPacks.add("sandbox");
                  wireContent = JSON.stringify({
                    truncated: true,
                    total_bytes: rawContent.length,
                    staged_path: staged,
                    hint: `Full JSON saved to ${staged}. Use sandbox_exec (e.g. jq or node) to analyze exact numbers without truncation.`,
                    preview: rawContent.slice(0, 2800),
                  });
                } else {
                  wireContent = `${rawContent.slice(0, MAX_INLINE_TOOL_BYTES)}\n... [truncated ${rawContent.length} bytes]`;
                }
              }

              this.emitTelemetry({
                subject: `creg:${threadId}`,
                kind: "tool_called",
                model: this.state.selectedModel,
                tool_name: c.name,
                latency_ms: durationMs,
                ok: !out.isError,
              });

              return {
                call: c,
                out,
                wireContent,
                resultPreview: rawContent.slice(0, 500),
                errorText: out.isError ? rawContent.slice(0, 300) : undefined,
                stagedPath,
                durationMs,
                status: out.isError ? ("error" as const) : ("done" as const),
              };
            } catch (err) {
              const durationMs = Date.now() - started;
              const message = err instanceof Error ? err.message : String(err);
              this.emitTelemetry({
                subject: `creg:${threadId}`,
                kind: "tool_called",
                model: this.state.selectedModel,
                tool_name: c.name,
                latency_ms: durationMs,
                ok: false,
                note: message.slice(0, 180),
              });
              return {
                call: c,
                out: {
                  content: JSON.stringify({ error: message }),
                  isError: true,
                } as ToolRunOutput<TAction, TExtra>,
                wireContent: JSON.stringify({ error: message }),
                resultPreview: undefined,
                errorText: message.slice(0, 300),
                stagedPath: undefined,
                durationMs,
                status: "error" as const,
              };
            }
          }),
        );

        let onlyPackLoads = true;
        for (const r of results) {
          if (r.out.unlockPacks?.length) {
            for (const p of r.out.unlockPacks) unlockedPacks.add(p);
          } else {
            onlyPackLoads = false;
          }

          if (r.out.actions?.length) {
            for (const act of r.out.actions) {
              const kind =
                act && typeof act === "object" && "kind" in act
                  ? String((act as Record<string, unknown>).kind)
                  : "action";
              this.emitTelemetry({
                subject: `creg:${threadId}`,
                kind: "action_card_shown",
                model: this.state.selectedModel,
                tool_name: r.call.name,
                action_kind: kind,
              });
            }
          }

          patchAssistant(
            (m) => ({
              ...m,
              toolCalls: (m.toolCalls ?? []).map((tc) =>
                tc.id === r.call.id
                  ? {
                      ...tc,
                      status: r.status,
                      durationMs: r.durationMs,
                      ...(r.out.summary ? { summary: r.out.summary } : {}),
                      ...(r.out.detail ? { detail: r.out.detail } : {}),
                      ...(r.out.resultCount !== undefined ? { resultCount: r.out.resultCount } : {}),
                      ...(r.stagedPath ? { stagedPath: r.stagedPath } : {}),
                      ...(r.resultPreview ? { resultPreview: r.resultPreview } : {}),
                      ...(r.errorText ? { error: r.errorText } : {}),
                    }
                  : tc,
              ),
              ...(r.out.actions?.length
                ? { actions: [...(m.actions ?? []), ...r.out.actions] }
                : {}),
              ...(r.out.extras && this.cfg.tools.mergeExtras
                ? { extras: this.cfg.tools.mergeExtras(m.extras, r.out.extras) }
                : r.out.extras
                  ? { extras: { ...(m.extras ?? {}), ...r.out.extras } as TExtra }
                  : {}),
            }),
            false,
          );

          wireMessages.push({
            role: "tool",
            tool_call_id: r.call.id,
            content: r.wireContent,
          });

          // If a tool requested visual inspection of images (e.g. inscription render), attach a synthetic user image turn.
          if (r.out.attachImages?.length && modelMeta?.vision !== false) {
            wireMessages.push({
              role: "user",
              content: [
                { type: "text", text: `[Visual inspection image(s) from ${r.call.name}]` },
                ...r.out.attachImages.map((url) => ({
                  type: "image_url",
                  image_url: { url },
                })),
              ],
            });
          }
        }

        // Free progressive pack-load rounds don't burn tool-round budget (up to MAX_FREE_PACK_ROUNDS).
        if (onlyPackLoads && freePackRoundsUsed < MAX_FREE_PACK_ROUNDS) {
          freePackRoundsUsed += 1;
        } else {
          toolRoundsUsed += 1;
        }

        // Prune older bulky tool payloads from wire history after round 2 to keep context crisp.
        if (toolRoundsUsed >= 3) {
          this.pruneOldToolPayloads(wireMessages);
        }
      }

      const sandboxSnapshot = await this.sandbox.exportState().catch(() => null);
      patchAssistant(
        (m) => ({
          ...m,
          status: "complete",
          ...(m.reasoningStartedMs && !m.reasoningDurationMs
            ? { reasoningDurationMs: Date.now() - m.reasoningStartedMs }
            : {}),
          ...(totalPromptTokens > 0 || totalCompletionTokens > 0 || totalCostSats > 0
            ? {
                cost: {
                  promptTokens: totalPromptTokens,
                  completionTokens: totalCompletionTokens,
                  costSats: totalCostSats,
                  costUsd: totalCostUsd,
                },
              }
            : {}),
          requestId: lastRequestId,
        }),
        false,
      );

      await this.updateThread(threadId, (t) => ({
        ...t,
        unlockedPacks: [...unlockedPacks],
        sandbox: sandboxSnapshot ?? t.sandbox,
        lastPromptTokens: totalPromptTokens || t.lastPromptTokens,
        updatedMs: Date.now(),
      }));

      this.emitTelemetry({
        subject: `creg:${threadId}`,
        kind: "chat_reply",
        model: this.state.selectedModel,
        latency_ms: Date.now() - turnStartedMs,
        ok: true,
      });

      const completedThread = this.state.threads.find((t) => t.id === threadId);
      const completedMsg = completedThread?.messages.find((m) => m.id === assistantId);
      const userPrompt =
        [...(completedThread?.messages ?? [])]
          .reverse()
          .find((m) => m.role === "user")?.content ?? "";
      const tcList = completedMsg?.toolCalls ?? [];
      this.cfg.onTurnComplete?.({
        threadId,
        messageId: assistantId,
        prompt: userPrompt,
        reply: completedMsg?.content ?? "",
        status: "complete",
        model: this.state.selectedModel,
        thinkingLevel: this.state.thinkingLevel,
        totalRounds: toolRoundsUsed + 1,
        totalSteps: tcList.length,
        totalLatencyMs: Date.now() - turnStartedMs,
        sandboxRuns: tcList.filter((tc) => tc.name.startsWith("sandbox_")).length,
        toolCalls: tcList,
        requestId: lastRequestId,
        cost: completedMsg?.cost,
      });

      void this.refreshAccount();
    } catch (err) {
      const aborted =
        ac.signal.aborted || (err instanceof DOMException && err.name === "AbortError");
      const message = aborted
        ? undefined
        : err instanceof Error
          ? err.message
          : "Something went wrong talking to Creg.";

      patchAssistant(
        (m) => ({
          ...m,
          status: aborted ? "stopped" : "error",
          ...(message ? { error: message } : {}),
        }),
        false,
      );

      if (!aborted) {
        this.setState({ error: message ?? "Error" });
        this.emitTelemetry({
          subject: `creg:${threadId}`,
          kind: "chat_data_error",
          model: this.state.selectedModel,
          latency_ms: Date.now() - turnStartedMs,
          ok: false,
          note: message?.slice(0, 180),
        });
      }

      const latest = this.state.threads.find((t) => t.id === threadId);
      const errMsg = latest?.messages.find((m) => m.id === assistantId);
      const errPrompt =
        [...(latest?.messages ?? [])]
          .reverse()
          .find((m) => m.role === "user")?.content ?? "";
      const errTcList = errMsg?.toolCalls ?? [];
      this.cfg.onTurnComplete?.({
        threadId,
        messageId: assistantId,
        prompt: errPrompt,
        reply: errMsg?.content ?? "",
        error: message,
        status: aborted ? "stopped" : "error",
        model: this.state.selectedModel,
        thinkingLevel: this.state.thinkingLevel,
        totalRounds: toolRoundsUsed + 1,
        totalSteps: errTcList.length,
        totalLatencyMs: Date.now() - turnStartedMs,
        sandboxRuns: errTcList.filter((tc) => tc.name.startsWith("sandbox_")).length,
        toolCalls: errTcList,
        requestId: lastRequestId,
        cost: errMsg?.cost,
      });
      if (latest) void this.persistThread(latest);
    } finally {
      this.aborts.delete(threadId);
      const nextRunning = { ...this.state.runningThreadIds };
      delete nextRunning[threadId];
      this.setState({ runningThreadIds: nextRunning });
    }
  }

  private collectActiveTools(unlockedPacks: Set<string>): ToolDefinition[] {
    const byName = new Map<string, ToolDefinition>();
    for (const t of this.cfg.tools.getCoreTools()) {
      byName.set(t.function.name, t);
    }
    for (const pack of unlockedPacks) {
      if (pack === "sandbox") {
        for (const t of SANDBOX_TOOL_SCHEMAS) {
          byName.set(t.function.name, t as unknown as ToolDefinition);
        }
      } else {
        for (const t of this.cfg.tools.getPackTools(pack)) {
          byName.set(t.function.name, t);
        }
      }
    }
    return [...byName.values()];
  }

  private summarizeAnyTool(
    name: string,
    args: Record<string, unknown>,
  ): { summary: string; detail?: string } {
    if (name === "sandbox_exec") {
      const cmd = typeof args.command === "string" ? args.command.slice(0, 64) : "";
      return { summary: "Running sandbox analysis", detail: cmd || undefined };
    }
    if (name === "sandbox_read_file") {
      return {
        summary: "Reading workspace file",
        detail: typeof args.path === "string" ? args.path : undefined,
      };
    }
    if (name === "sandbox_write_file") {
      return {
        summary: "Writing workspace file",
        detail: typeof args.path === "string" ? args.path : undefined,
      };
    }
    if (name === "sandbox_list_files") {
      return { summary: "Listing workspace files" };
    }
    return this.cfg.tools.summarizeTool(name, args);
  }

  private async dispatchTool(
    name: string,
    args: Record<string, unknown>,
    threadId: string,
    signal: AbortSignal,
  ): Promise<ToolRunOutput<TAction, TExtra>> {
    if (
      name === "sandbox_exec" ||
      name === "sandbox_read_file" ||
      name === "sandbox_write_file" ||
      name === "sandbox_list_files"
    ) {
      const result = await this.sandbox.executeTool(name, args);
      return {
        content: result,
        isError: result.ok === false || (typeof result.exit_code === "number" && result.exit_code !== 0),
      };
    }
    return this.cfg.tools.executeTool(name, args, {
      threadId,
      sandbox: this.sandbox,
      signal,
    });
  }

  private buildWireHistory(thread: ThreadDoc<TAction, TExtra>): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [
      { role: "system", content: this.cfg.tools.getSystemPrompt() },
    ];
    let startIdx = 0;
    if (thread.compaction) {
      const idx = thread.messages.findIndex((m) => m.id === thread.compaction?.throughMessageId);
      if (idx >= 0) {
        startIdx = idx + 1;
        out.push({
          role: "system",
          content: `Summary of earlier conversation:\n${thread.compaction.summary}`,
        });
      }
    }
    for (let i = startIdx; i < thread.messages.length; i += 1) {
      const m = thread.messages[i];
      if (m.role === "user") {
        out.push({ role: "user", content: formatWireUserContent(m) });
      } else if (m.content) {
        out.push({ role: "assistant", content: m.content });
      }
    }
    return out;
  }

  private pruneOldToolPayloads(wireMessages: Record<string, unknown>[]): void {
    let seenToolFromEnd = 0;
    for (let i = wireMessages.length - 1; i >= 0; i -= 1) {
      const m = wireMessages[i];
      if (m.role !== "tool") continue;
      seenToolFromEnd += 1;
      if (seenToolFromEnd > 6 && typeof m.content === "string" && m.content.length > 2_000) {
        m.content = `${m.content.slice(0, 800)}\n... [pruned older tool output]`;
      }
    }
  }

  private async updateThread(
    threadId: string,
    fn: (t: ThreadDoc<TAction, TExtra>) => ThreadDoc<TAction, TExtra>,
    persist = true,
  ): Promise<void> {
    let updated: ThreadDoc<TAction, TExtra> | null = null;
    const threads = this.state.threads.map((t) => {
      if (t.id !== threadId) return t;
      updated = fn(t);
      return updated;
    });
    threads.sort((a, b) => b.updatedMs - a.updatedMs);
    this.setState({ threads });
    if (persist && updated) {
      await this.persistThread(updated);
    }
  }

  private async persistThread(doc: ThreadDoc<TAction, TExtra>): Promise<void> {
    await this.db.putThread(doc);
    this.channel?.postMessage({ type: "sync", threadId: doc.id });
  }
}

export function createCregStore<
  TAction = Record<string, unknown>,
  TExtra = Record<string, unknown>,
>(cfg: CregStoreConfig<TAction, TExtra>): CregStore<TAction, TExtra> {
  return new CregStore<TAction, TExtra>(cfg);
}
