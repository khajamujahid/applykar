/**
 * Vercel AI Gateway (OpenAI-compatible Chat Completions). Auth: AI_GATEWAY_API_KEY (worker / CI) or the deployment's
 * VERCEL_OIDC_TOKEN. A $0 fallback goes straight to Google's OpenAI-compatible Gemini endpoint (GEMINI_API_KEY, free tier)
 * when the key is set and the gateway is missing, billing-blocked or failing. Returns a typed error instead of throwing so callers can fall back to rule-based behaviour.
 *
 * Reliability (Dec 2026): thinking is off for form Q&A (thinking_budget 0 on Gemini 2.5, minimal reasoning on newer models),
 * 429 / 503 responses back off exponentially (honouring Retry-After) inside the caller's time budget, a rate-limited or
 * retired Gemini model falls through to GEMINI_FALLBACK_MODEL, and every call logs one structured line with no secrets.
 */
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ToolSpec = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };

export type ChatResult =
  | { ok: true; content: string; toolCalls: ToolCall[]; model: string }
  | { ok: false; error: string; code: "not_configured" | "billing" | "http" | "network" | "rate_limited" };

export const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";

export function gatewayModel(): string {
  return process.env.AI_GATEWAY_MODEL || "google/gemini-2.5-flash";
}

export function gatewayToken(): string | null {
  return process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || null;
}

export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

/**
 * gemini-2.5-flash with thinking off. (gemini-2.5-flash-lite is "no longer available to new users" on this key, Dec 2026;
 * the lite fallback is the current flash-lite.)
 */
export function geminiModel(): string {
  return process.env.GEMINI_MODEL || "gemini-2.5-flash";
}

export function geminiFallbackModel(): string {
  return process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";
}

export function geminiToken(): string | null {
  return process.env.GEMINI_API_KEY || null;
}

// After a billing / verification refusal, skip the gateway for a while so every chat message doesn't pay a failed round trip.
let blocked: { until: number; error: string } | null = null;
const BLOCK_MS = 30 * 60_000;

export type ChatOptions = { tools?: ToolSpec[]; json?: boolean; timeoutMs?: number; /** Short tag for the log line (e.g. "form_qa"). */ purpose?: string };

/** One structured log line per provider attempt. Never includes tokens, prompts or answers. */
export type LlmCallLog = { evt: "llm_call"; provider: string; model: string; purpose: string; ok: boolean; status?: number; code?: string; attempt: number; latencyMs: number; error?: string };
let logger: (entry: LlmCallLog) => void = (entry) => console.log(JSON.stringify(entry));
export function setLlmLogger(fn: (entry: LlmCallLog) => void): void {
  logger = fn;
}

/** Strips anything that looks like a key or bearer token from provider error text before it is logged or stored. */
export function redact(text: string): string {
  return text.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[key]").replace(/Bearer\s+[\w.-]+/gi, "Bearer [redacted]").replace(/\b(sk|vck|ghp)_[\w-]{10,}/g, "[key]").slice(0, 300);
}

/** Thinking off: Gemini 2.5 takes thinking_budget 0; newer models (3.x) reject that and take reasoning_effort "minimal". */
export function thinkingOff(provider: "gateway" | "gemini", model: string): Record<string, unknown> {
  if (provider === "gemini") {
    return /gemini-2\.5/.test(model) ? { extra_body: { google: { thinking_config: { thinking_budget: 0 } } } } : { reasoning_effort: "minimal" };
  }
  return /gemini-2\.5/.test(model) ? { providerOptions: { google: { thinkingConfig: { thinkingBudget: 0 } } } } : {};
}

/** Backoff for attempt n (1-based): Retry-After when given (capped), else 1s, 2s, 4s… plus jitter. */
export function backoffMs(attempt: number, retryAfter: string | null, random = Math.random): number {
  const ra = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(ra) && ra >= 0) return Math.min(ra * 1000, 15_000);
  return Math.min(1000 * 2 ** (attempt - 1), 8_000) + Math.floor(random() * 400);
}

type Attempt = ChatResult & { status?: number; retryAfter?: string | null };

/** One OpenAI-compatible Chat Completions call. `label` names the provider in error messages. */
async function callOnce(url: string, token: string, model: string, label: string, provider: "gateway" | "gemini", messages: ChatMessage[], options: ChatOptions, timeoutMs: number): Promise<Attempt> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        ...(options.tools?.length ? { tools: options.tools, tool_choice: "auto" } : {}),
        ...(options.json ? { response_format: { type: "json_object" } } : {}),
        ...thinkingOff(provider, model),
      }),
      signal: AbortSignal.timeout(Math.max(1_000, timeoutMs)),
    });
    const raw = (await response.json().catch(() => ({}))) as unknown;
    const body = (Array.isArray(raw) ? raw[0] : raw) as {
      choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[];
      error?: { message?: string; type?: string; status?: string };
      model?: string;
    };
    if (!response.ok) {
      const message = redact(body?.error?.message ?? `${label} returned ${response.status}`);
      const billing = body?.error?.type === "customer_verification_required" || /credit card|credits|budget/i.test(message);
      const limited = response.status === 429 || body?.error?.status === "RESOURCE_EXHAUSTED";
      return { ok: false, code: billing ? "billing" : limited ? "rate_limited" : "http", error: message, status: response.status, retryAfter: response.headers.get("retry-after") };
    }
    const msg = body?.choices?.[0]?.message;
    return { ok: true, content: msg?.content ?? "", toolCalls: msg?.tool_calls ?? [], model: body?.model ?? model };
  } catch (error) {
    return { ok: false, code: "network", error: redact(error instanceof Error ? error.message : `${label} request failed`) };
  }
}

type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Calls one provider/model with up to 3 attempts on 429/503, inside the overall deadline. Logs every attempt. */
async function callProvider(
  url: string, token: string, model: string, label: string, provider: "gateway" | "gemini",
  messages: ChatMessage[], options: ChatOptions, deadline: number, sleep: Sleep,
): Promise<Attempt> {
  let last: Attempt = { ok: false, code: "network", error: `${label}: no time left` };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const left = deadline - Date.now();
    if (left < 1_500) break;
    const started = Date.now();
    last = await callOnce(url, token, model, label, provider, messages, options, left);
    logger({
      evt: "llm_call", provider, model, purpose: options.purpose ?? "chat", ok: last.ok, attempt, latencyMs: Date.now() - started,
      ...(last.ok ? {} : { status: last.status, code: last.code, error: last.error.slice(0, 160) }),
    });
    const retryable = !last.ok && (last.status === 429 || last.status === 503 || last.code === "rate_limited");
    if (!retryable) return last;
    const wait = backoffMs(attempt, last.ok ? null : last.retryAfter ?? null);
    if (attempt === 3 || Date.now() + wait > deadline - 1_500) break;
    await sleep(wait);
  }
  return last;
}

export async function chat(messages: ChatMessage[], options: ChatOptions = {}, deps: { sleep?: Sleep } = {}): Promise<ChatResult> {
  const sleep = deps.sleep ?? realSleep;
  const deadline = Date.now() + (options.timeoutMs ?? 45_000);
  const token = gatewayToken();
  const gemini = geminiToken();
  let primary: ChatResult;
  if (!token) primary = { ok: false, code: "not_configured", error: "AI Gateway is not configured (AI_GATEWAY_API_KEY)." };
  else if (blocked && blocked.until > Date.now()) primary = { ok: false, code: "billing", error: blocked.error };
  else {
    // With a Gemini key as backup, the gateway gets a single attempt and at most half the budget.
    const gwDeadline = gemini ? Date.now() + Math.floor((deadline - Date.now()) / 2) : deadline;
    const result = await callProvider(`${GATEWAY_URL}/chat/completions`, token, gatewayModel(), "AI Gateway", "gateway", messages, options, gwDeadline, sleep);
    if (!result.ok && (result.code === "billing" || result.status === 401 || result.status === 403)) blocked = { until: Date.now() + BLOCK_MS, error: result.error };
    primary = stripAttempt(result);
  }
  if (primary.ok || !gemini) return primary;
  // $0 fallback: Gemini's own OpenAI-compatible endpoint, same payload, thinking off.
  let fallback = await callProvider(GEMINI_URL, gemini, geminiModel(), "Gemini API", "gemini", messages, options, deadline, sleep);
  const alt = geminiFallbackModel();
  if (!fallback.ok && alt && alt !== geminiModel() && (fallback.code === "rate_limited" || fallback.status === 404 || fallback.status === 503)) {
    fallback = await callProvider(GEMINI_URL, gemini, alt, "Gemini API", "gemini", messages, options, deadline, sleep);
  }
  return fallback.ok ? stripAttempt(fallback) : { ok: false, code: fallback.code, error: `${fallback.error} (after ${primary.code}: ${primary.error})`.slice(0, 400) };
}

function stripAttempt(a: Attempt): ChatResult {
  if (a.ok) return { ok: true, content: a.content, toolCalls: a.toolCalls, model: a.model };
  return { ok: false, code: a.code, error: a.error };
}
