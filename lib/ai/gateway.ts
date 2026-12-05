/**
 * Vercel AI Gateway (OpenAI-compatible Chat Completions). Auth: AI_GATEWAY_API_KEY (worker / CI) or the deployment's
 * VERCEL_OIDC_TOKEN. A $0 fallback goes straight to Google's OpenAI-compatible Gemini endpoint (GEMINI_API_KEY, free tier)
 * when the key is set and the gateway is missing, billing-blocked or failing. Returns a typed error instead of throwing so callers can fall back to rule-based behaviour.
 */
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ToolSpec = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };

export type ChatResult =
  | { ok: true; content: string; toolCalls: ToolCall[]; model: string }
  | { ok: false; error: string; code: "not_configured" | "billing" | "http" | "network" };

export const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";

export function gatewayModel(): string {
  return process.env.AI_GATEWAY_MODEL || "google/gemini-2.5-flash";
}

export function gatewayToken(): string | null {
  return process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || null;
}

export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

export function geminiModel(): string {
  return process.env.GEMINI_MODEL || "gemini-2.5-flash";
}

export function geminiToken(): string | null {
  return process.env.GEMINI_API_KEY || null;
}

// After a billing / verification refusal, skip the gateway for a while so every chat message doesn't pay a failed round trip.
let blocked: { until: number; error: string } | null = null;
const BLOCK_MS = 30 * 60_000;

type ChatOptions = { tools?: ToolSpec[]; json?: boolean; timeoutMs?: number };

/** One OpenAI-compatible Chat Completions call. `label` names the provider in error messages. */
async function callProvider(url: string, token: string, model: string, label: string, messages: ChatMessage[], options: ChatOptions): Promise<ChatResult & { status?: number }> {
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
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
    });
    const body = (await response.json().catch(() => ({}))) as {
      choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[];
      error?: { message?: string; type?: string };
      model?: string;
    };
    if (!response.ok) {
      const message = body.error?.message ?? `${label} returned ${response.status}`;
      const billing = body.error?.type === "customer_verification_required" || /credit card|credits|budget/i.test(message);
      return { ok: false, code: billing ? "billing" : "http", error: message, status: response.status };
    }
    const msg = body.choices?.[0]?.message;
    return { ok: true, content: msg?.content ?? "", toolCalls: msg?.tool_calls ?? [], model: body.model ?? model };
  } catch (error) {
    return { ok: false, code: "network", error: error instanceof Error ? error.message : `${label} request failed` };
  }
}

export async function chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResult> {
  const token = gatewayToken();
  const gemini = geminiToken();
  let primary: ChatResult;
  if (!token) primary = { ok: false, code: "not_configured", error: "AI Gateway is not configured (AI_GATEWAY_API_KEY)." };
  else if (blocked && blocked.until > Date.now()) primary = { ok: false, code: "billing", error: blocked.error };
  else {
    const result = await callProvider(`${GATEWAY_URL}/chat/completions`, token, gatewayModel(), "AI Gateway", messages, options);
    if (!result.ok && (result.code === "billing" || result.status === 401 || result.status === 403)) blocked = { until: Date.now() + BLOCK_MS, error: result.error };
    primary = result;
  }
  if (primary.ok || !gemini) return primary;
  // $0 fallback: Gemini's own OpenAI-compatible endpoint, same payload.
  const fallback = await callProvider(GEMINI_URL, gemini, geminiModel(), "Gemini API", messages, options);
  return fallback.ok ? fallback : { ok: false, code: fallback.code, error: `${fallback.error} (after ${primary.code}: ${primary.error})`.slice(0, 400) };
}
