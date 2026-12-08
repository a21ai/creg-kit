// Parameterized OpenAI-compatible Creg Gateway client.
// Works identically against `ai.ordinalswallet.com`, `turbo.ordinalswallet.com/ai`,
// and `ai.twetch.com/v1`.
import { readStream, type StreamEvent } from "./sse";
import type { AiModel, CregAccount, CregTelemetryEvent, ThinkingLevel, ToolDefinition } from "./types";

export class GatewayError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly body?: Record<string, unknown>;

  constructor(status: number, message: string, body?: Record<string, unknown>) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = typeof body?.code === "string" ? body.code : undefined;
    this.body = body;
  }
}

export interface GatewayClientConfig {
  /** Base URL without trailing slash (e.g. `https://ai.ordinalswallet.com/v1` or `${API_URL}/ai`). */
  baseUrl: string;
  /** Optional auth header supplier (e.g. `Bearer ows1....` or `Bearer tw-ai-...`). */
  getAuthHeader?: () => Promise<string | null> | string | null;
  /** Optional connected wallet address header for read-only quota attribution. */
  getWalletAddress?: () => string | null;
}

export interface ChatRequest {
  model: string;
  messages: unknown[];
  tools?: ToolDefinition[];
  thinkingLevel?: ThinkingLevel;
  nitro?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
}

export class CregGatewayClient {
  private readonly cfg: GatewayClientConfig;

  constructor(cfg: GatewayClientConfig) {
    this.cfg = {
      ...cfg,
      baseUrl: cfg.baseUrl.replace(/\/+$/, ""),
    };
  }

  private async headers(extra?: Record<string, string>): Promise<Record<string, string>> {
    const out: Record<string, string> = {
      "Content-Type": "application/json",
      ...extra,
    };
    const auth = await this.cfg.getAuthHeader?.();
    if (auth) out.Authorization = auth;
    const addr = this.cfg.getWalletAddress?.();
    if (addr) out["X-OW-Address"] = addr;
    return out;
  }

  async models(signal?: AbortSignal): Promise<{ models: AiModel[]; plan?: CregAccount["plan"] }> {
    const res = await fetch(`${this.cfg.baseUrl}/models`, {
      method: "GET",
      headers: await this.headers(),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    });
    if (!res.ok) {
      throw await this.parseError(res);
    }
    const json = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
      models?: Array<Record<string, unknown>>;
      plan?: Record<string, unknown>;
    };
    const rawList = Array.isArray(json.models)
      ? json.models
      : Array.isArray(json.data)
        ? json.data
        : [];
    const models: AiModel[] = rawList.map((m) => {
      const id = String(m.id ?? "");
      const providerId = id.includes("/") ? id.split("/")[0] : "creg";
      return {
        id,
        name: String(m.name ?? id),
        upstream: m.upstream === "watt" ? "watt" : "openrouter",
        reasoning: Boolean(m.reasoning),
        default: Boolean(m.default),
        vision: Boolean(m.vision),
        contextLength:
          typeof m.context_length === "number"
            ? m.context_length
            : typeof m.contextLength === "number"
              ? m.contextLength
              : 128_000,
        promptUsdPerM:
          typeof m.prompt_usd_per_m === "number" ? m.prompt_usd_per_m : undefined,
        completionUsdPerM:
          typeof m.completion_usd_per_m === "number" ? m.completion_usd_per_m : undefined,
        planIncluded: Boolean(m.plan_included ?? m.planIncluded),
        providerId,
      };
    });
    return { models };
  }

  async account(signal?: AbortSignal): Promise<CregAccount> {
    const res = await fetch(`${this.cfg.baseUrl}/account`, {
      method: "GET",
      headers: await this.headers(),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    });
    if (!res.ok) {
      throw await this.parseError(res);
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const p = (raw.plan && typeof raw.plan === "object" ? raw.plan : {}) as Record<string, unknown>;
    return {
      authenticated: Boolean(raw.authenticated),
      address: typeof raw.address === "string" ? raw.address : null,
      creditsSats: Number(raw.credits_sats ?? 0),
      creditsUsd: Number(raw.credits_usd ?? 0),
      freeRemainingTokens: Number(raw.free_remaining_tokens ?? 0),
      freeDailyLimitTokens: Number(raw.free_daily_limit_tokens ?? 0),
      treasuryAddress: typeof raw.treasury_address === "string" ? raw.treasury_address : null,
      plan: {
        name: String(p.name ?? "OW Purple"),
        accent: String(p.accent ?? "#9E77ED"),
        active: Boolean(p.active),
        includedModel: String(p.included_model ?? "deepseek/deepseek-v4.1-flash-1017"),
        monthlyDisplayTokens: Number(p.monthly_display_tokens ?? 10_000_000),
        remainingDisplayTokens: Number(p.remaining_display_tokens ?? 0),
        monthlyPriceUsd: Number(p.monthly_price_usd ?? 15),
        minTopupUsd: Number(p.min_topup_usd ?? 5),
        perks: Array.isArray(p.perks) ? p.perks.map(String) : [],
        resetsAtMs: typeof p.resets_at_ms === "number" ? p.resets_at_ms : undefined,
      },
    };
  }

  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    const effortMap: Record<ThinkingLevel, string> = {
      low: "low",
      medium: "medium",
      high: "high",
      extra: "high",
    };
    const payload: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(req.tools && req.tools.length > 0 ? { tools: req.tools, tool_choice: "auto" } : {}),
      ...(req.thinkingLevel ? { reasoning: { effort: effortMap[req.thinkingLevel] } } : {}),
      ...(req.nitro ? { nitro: true } : {}),
      ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
    };

    const res = await fetch(`${this.cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: await this.headers({ Accept: "text/event-stream" }),
      body: JSON.stringify(payload),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: req.signal,
    });

    if (!res.ok) {
      throw await this.parseError(res);
    }
    if (!res.body) {
      throw new GatewayError(502, "Empty streaming response from Creg gateway.");
    }
    yield* readStream(res.body);
  }

  async postEvent(ev: CregTelemetryEvent): Promise<void> {
    try {
      await fetch(`${this.cfg.baseUrl}/events`, {
        method: "POST",
        headers: await this.headers(),
        body: JSON.stringify(ev),
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        keepalive: true,
      });
    } catch {
      // Telemetry is strictly best-effort and never blocks chat.
    }
  }

  async claimCreditTopup(params: {
    address: string;
    txid: string;
    kind: "credits" | "purple_monthly";
    amount_sats: number;
  }): Promise<CregAccount> {
    const res = await fetch(`${this.cfg.baseUrl}/credits/claim`, {
      method: "POST",
      headers: await this.headers(),
      body: JSON.stringify(params),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) throw await this.parseError(res);
    return this.account();
  }

  private async parseError(res: Response): Promise<GatewayError> {
    let body: Record<string, unknown> | undefined;
    let message = `Gateway error (${res.status})`;
    try {
      const text = await res.text();
      if (text) {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        body = parsed;
        if (typeof parsed.error === "string") message = parsed.error;
        else if (
          parsed.error &&
          typeof parsed.error === "object" &&
          typeof (parsed.error as Record<string, unknown>).message === "string"
        ) {
          message = String((parsed.error as Record<string, unknown>).message);
        } else if (typeof parsed.message === "string") {
          message = parsed.message;
        }
      }
    } catch {
      // keep default status message
    }
    return new GatewayError(res.status, message, body);
  }
}
