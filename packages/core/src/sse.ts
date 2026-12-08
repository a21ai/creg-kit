// The streaming half of an OpenAI-shaped chat completion, read from bytes.
// Extracted from Twetch web/src/aichat/sse.ts and generalized for both billed
// and plan-included/free-tier streams.
import type { ReplyCost, WebCitation } from "./types";

export type StreamEvent =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool_call"; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { kind: "citation"; citation: WebCitation }
  | { kind: "image"; url: string }
  | { kind: "usage"; requestId: string | null; cost: ReplyCost; balanceSats: number | null }
  | { kind: "error"; message: string }
  | { kind: "done" };

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Parse `usage` from an SSE chunk, tolerating both billed (`cost_sats`) and free/plan-included streams. */
export function costOf(usage: Record<string, unknown>): ReplyCost | null {
  const promptTokens = num(usage.prompt_tokens);
  const completionTokens = num(usage.completion_tokens);
  const sats = num(usage.cost_sats);
  if (promptTokens == null && completionTokens == null && sats == null) return null;
  const safeSats = sats != null && Number.isSafeInteger(sats) && sats >= 0 ? sats : 0;
  return {
    promptTokens: promptTokens ?? 0,
    completionTokens: completionTokens ?? 0,
    costSats: safeSats,
    costUsd: num(usage.cost_usd) ?? 0,
  };
}

/** One `data:` payload as events. Unreadable payloads are dropped silently. */
export function eventsOf(payload: string): StreamEvent[] {
  if (payload === "[DONE]") return [{ kind: "done" }];
  let chunk: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!parsed || typeof parsed !== "object") return [];
    chunk = parsed as Record<string, unknown>;
  } catch {
    return [];
  }
  const out: StreamEvent[] = [];
  const error = chunk.error as { message?: unknown } | undefined;
  if (error) {
    out.push({
      kind: "error",
      message:
        typeof error.message === "string" ? error.message : "The model stopped with an error.",
    });
  }
  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  const choice0 = choices[0] as
    | { delta?: Record<string, unknown>; message?: Record<string, unknown> }
    | undefined;
  const delta = choice0?.delta ?? choice0?.message;
  if (delta) {
    const reasoning = delta.reasoning ?? delta.reasoning_content;
    if (typeof reasoning === "string" && reasoning) {
      out.push({ kind: "reasoning", text: reasoning });
    }
    if (typeof delta.content === "string" && delta.content) {
      out.push({ kind: "text", text: delta.content });
    } else if (Array.isArray(delta.content)) {
      for (const part of delta.content) {
        if (!part || typeof part !== "object") continue;
        const p = part as Record<string, unknown>;
        if (p.type === "text" && typeof p.text === "string" && p.text) {
          out.push({ kind: "text", text: p.text });
        } else if (p.type === "image_url") {
          const urlObj =
            p.image_url && typeof p.image_url === "object"
              ? (p.image_url as Record<string, unknown>)
              : null;
          const url = typeof urlObj?.url === "string" ? urlObj.url : null;
          if (url && (/^data:image\//i.test(url) || /^https?:\/\//i.test(url))) {
            out.push({ kind: "image", url });
          }
        }
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const raw of delta.tool_calls) {
        if (!raw || typeof raw !== "object") continue;
        const tc = raw as Record<string, unknown>;
        const index =
          typeof tc.index === "number" && Number.isInteger(tc.index) ? tc.index : 0;
        const fn =
          tc.function && typeof tc.function === "object"
            ? (tc.function as Record<string, unknown>)
            : null;
        out.push({
          kind: "tool_call",
          index,
          ...(typeof tc.id === "string" && tc.id ? { id: tc.id } : {}),
          ...(fn && typeof fn.name === "string" && fn.name ? { name: fn.name } : {}),
          ...(fn && typeof fn.arguments === "string" && fn.arguments
            ? { argumentsDelta: fn.arguments }
            : {}),
        });
      }
    }
    if (Array.isArray(delta.annotations)) {
      for (const raw of delta.annotations) {
        if (!raw || typeof raw !== "object") continue;
        const ann = raw as Record<string, unknown>;
        const cite =
          ann.url_citation && typeof ann.url_citation === "object"
            ? (ann.url_citation as Record<string, unknown>)
            : ann;
        if (typeof cite.url === "string" && /^https?:\/\//i.test(cite.url)) {
          out.push({
            kind: "citation",
            citation: {
              url: cite.url,
              ...(typeof cite.title === "string" && cite.title ? { title: cite.title } : {}),
              ...(typeof cite.content === "string" && cite.content
                ? { content: cite.content }
                : {}),
            },
          });
        }
      }
    }
    if (Array.isArray(delta.images)) {
      for (const raw of delta.images) {
        if (!raw || typeof raw !== "object") continue;
        const img = raw as Record<string, unknown>;
        const urlObj =
          img.image_url && typeof img.image_url === "object"
            ? (img.image_url as Record<string, unknown>)
            : null;
        const url =
          typeof urlObj?.url === "string"
            ? urlObj.url
            : typeof img.url === "string"
              ? img.url
              : null;
        if (url && (/^data:image\//i.test(url) || /^https?:\/\//i.test(url))) {
          out.push({ kind: "image", url });
        }
      }
    }
  }
  if (chunk.usage && typeof chunk.usage === "object") {
    const usage = chunk.usage as Record<string, unknown>;
    const cost = costOf(usage);
    if (cost) {
      out.push({
        kind: "usage",
        requestId: typeof chunk.request_id === "string" ? chunk.request_id : null,
        cost,
        balanceSats: num(usage.balance_sats),
      });
    }
  }
  return out;
}

/** Takes text as it arrives and hands back whole `data:` payloads. */
export class SseLines {
  private rest = "";
  private data: string[] = [];

  push(text: string): string[] {
    this.rest += text;
    const payloads: string[] = [];
    for (;;) {
      const at = this.rest.search(/\r\n|\n|\r/);
      if (at < 0) break;
      if (this.rest[at] === "\r" && at === this.rest.length - 1) break;
      const line = this.rest.slice(0, at);
      this.rest = this.rest.slice(at + (this.rest.startsWith("\r\n", at) ? 2 : 1));
      this.line(line, payloads);
    }
    return payloads;
  }

  end(): string[] {
    const payloads: string[] = [];
    if (this.rest) this.line(this.rest.replace(/\r$/, ""), payloads);
    this.rest = "";
    this.line("", payloads);
    return payloads;
  }

  private line(line: string, payloads: string[]): void {
    if (line === "") {
      if (this.data.length) payloads.push(this.data.join("\n"));
      this.data = [];
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field !== "data") return;
    this.data.push(colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, ""));
  }
}

export async function* readStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const lines = new SseLines();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const payloads = done
        ? [...lines.push(decoder.decode()), ...lines.end()]
        : lines.push(decoder.decode(value, { stream: true }));
      for (const payload of payloads) {
        for (const event of eventsOf(payload)) {
          yield event;
          if (event.kind === "done") return;
        }
      }
      if (done) return;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
