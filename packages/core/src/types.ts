import type { ThreadSandboxState } from "../../sandbox/src/index";

export type ThinkingLevel = "low" | "medium" | "high" | "extra";

export interface ReplyCost {
  promptTokens: number;
  completionTokens: number;
  costSats: number;
  costUsd: number;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  summary: string;
  detail?: string;
  args?: Record<string, unknown>;
  resultPreview?: string;
  error?: string;
  status: "running" | "done" | "error";
  startedMs: number;
  durationMs?: number;
  resultCount?: number;
  stagedPath?: string;
}

export interface WebCitation {
  url: string;
  title?: string;
  content?: string;
}

export interface AttachedImage {
  name: string;
  mimeType: string;
  dataUrl: string;
}

export interface AttachedFile {
  name: string;
  mimeType: string;
  size: number;
  text: string;
}

export interface ChatMessage<TAction = Record<string, unknown>, TExtra = Record<string, unknown>> {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  reasoningStartedMs?: number;
  reasoningDurationMs?: number;
  createdMs: number;
  model?: string;
  status?: "running" | "complete" | "stopped" | "error";
  error?: string;
  images?: AttachedImage[];
  files?: AttachedFile[];
  generatedImages?: string[];
  toolCalls?: ToolCallRecord[];
  citations?: WebCitation[];
  actions?: TAction[];
  extras?: TExtra;
  cost?: ReplyCost;
  requestId?: string | null;
}

export interface ThreadCompaction {
  summary: string;
  throughMessageId: string;
  compactedMs: number;
}

export interface ThreadDoc<TAction = Record<string, unknown>, TExtra = Record<string, unknown>> {
  id: string;
  title: string;
  createdMs: number;
  updatedMs: number;
  model?: string;
  messages: ChatMessage<TAction, TExtra>[];
  compaction?: ThreadCompaction;
  sandbox?: ThreadSandboxState | null;
  lastPromptTokens?: number;
  unlockedPacks?: string[];
}

export interface AiModel {
  id: string;
  name: string;
  upstream?: "openrouter" | "watt";
  reasoning?: boolean;
  default?: boolean;
  vision?: boolean;
  contextLength: number;
  promptUsdPerM?: number;
  completionUsdPerM?: number;
  planIncluded?: boolean;
  providerId?: string;
}

export interface PlanAllowance {
  name: string;
  accent: string;
  active: boolean;
  includedModel: string;
  monthlyDisplayTokens: number;
  remainingDisplayTokens: number;
  monthlyPriceUsd: number;
  minTopupUsd: number;
  perks: string[];
  resetsAtMs?: number;
}

export interface CregAccount {
  authenticated: boolean;
  address?: string | null;
  plan: PlanAllowance;
  creditsSats: number;
  creditsUsd: number;
  freeRemainingTokens: number;
  freeDailyLimitTokens: number;
  treasuryAddress?: string | null;
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolRunOutput<TAction = Record<string, unknown>, TExtra = Record<string, unknown>> {
  /** Raw JSON string or object returned to the LLM. If >10KB, automatically staged into sandbox. */
  content: string | Record<string, unknown>;
  /** Human-readable label shown in the collapsible worklog. */
  summary?: string;
  /** Short detail suffix (e.g. search query or endpoint path). */
  detail?: string;
  /** Optional result count badge. */
  resultCount?: number;
  /** Non-blocking action cards attached to the assistant message (e.g. PSBT signing cards). */
  actions?: TAction[];
  /** Domain-specific structured visual cards (inscriptions, collections, UTXOs, etc.). */
  extras?: Partial<TExtra>;
  /** Tool pack names to unlock at zero round cost. */
  unlockPacks?: string[];
  /** Optional image data URLs/URLs to attach for multimodal inspection. */
  attachImages?: string[];
  /** Whether the tool returned an error condition. */
  isError?: boolean;
}

export type CregEventKind =
  | "chat_prompt"
  | "chat_reply"
  | "tool_called"
  | "action_card_shown"
  | "psbt_built"
  | "psbt_signed"
  | "tx_broadcast"
  | "action_cancelled"
  | "chat_feedback_helpful"
  | "chat_data_error";

export interface CregTelemetryEvent {
  surface: string;
  entity_id?: string;
  subject: string;
  ts_ms: number;
  kind: CregEventKind;
  model?: string;
  tool_name?: string;
  action_kind?: string;
  latency_ms?: number;
  value_sats?: number;
  ok?: boolean;
  note?: string;
}

export interface CregTurnTrace {
  threadId: string;
  messageId: string;
  prompt: string;
  reply: string;
  error?: string;
  status: "complete" | "stopped" | "error";
  model: string;
  thinkingLevel: ThinkingLevel;
  totalRounds: number;
  totalSteps: number;
  totalLatencyMs: number;
  sandboxRuns: number;
  toolCalls: ToolCallRecord[];
  requestId?: string | null;
  cost?: ReplyCost;
}

export interface SlashCommandDef {
  command: string;
  label: string;
  description: string;
  insertText?: string;
  run?: (arg: string) => void;
}
