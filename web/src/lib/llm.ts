// Structured JSON calls to any OpenAI-compatible chat endpoint: the AI box (llama.cpp, Ollama, LM Studio,
// vLLM) or OpenRouter. No server imports, so tests run it with a fake fetch. lib/models.ts wires it to env.
import type { JsonModel, ModelPart } from "./captions/model.ts";

export type Endpoint = {
  /** Shown in the app: "AI box" or "OpenRouter". */
  name: string;
  /** Base URL ending in /v1, e.g. http://ai-box:8080/v1 or https://openrouter.ai/api/v1 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
  /**
   * Cap on the reply's length. Without it OpenRouter reserves the model's whole output limit (65,536 for
   * Gemini Flash) against your balance and refuses the call with 402 when the balance can't cover it.
   */
  maxTokens?: number;
  /**
   * At most this many calls in flight to this server at once; the rest wait here. The AI box answers
   * one or two at a time, and calls left queuing behind it run into a gateway's timeout (LiteLLM's)
   * before they even start. The timeout above counts from when a call actually goes out.
   */
  concurrency?: number;
  /** Extra body fields (OpenRouter: only route to providers that honour the JSON schema). */
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
};

type Fetch = typeof fetch;

export class ModelError extends Error {}

/** Enough for the longest reply (a plan or a reel analysis) with room for a reasoning model's thinking. */
export const DEFAULT_MAX_TOKENS = 8192;

/** Content of a chat reply as JSON: tolerates ```json fences and a reasoning model's <think> block. */
export function parseJsonReply(content: string): unknown {
  let text = content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced) text = fenced[1];
  if (!text.startsWith("{") && !text.startsWith("[")) {
    // Some local models add a sentence before the object; take the outermost braces.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) text = text.slice(start, end + 1);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ModelError(`The model's reply wasn't JSON: ${content.slice(0, 200)}`);
  }
}

function messages(system: string, parts: ModelPart[]) {
  const content = parts.map((p) =>
    "text" in p ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:${p.image.mimeType};base64,${p.image.base64}` } },
  );
  return [
    { role: "system", content: system },
    // Text-only calls send a plain string; some local servers handle that better than a one-part array.
    { role: "user", content: content.every((c) => c.type === "text") ? content.map((c) => (c as { text: string }).text).join("\n\n") : content },
  ];
}

/**
 * Models that refuse a temperature (newer Claude models on OpenRouter list no `temperature`, so with
 * require_parameters OpenRouter answers 404 "No endpoints found"). Learnt on the first refusal.
 */
const noTemperature = new Set<string>();
const NO_ENDPOINTS = /no endpoints found/i;

/** A plain counting semaphore per server. */
const gates = new Map<string, { active: number; waiting: (() => void)[] }>();

async function withGate<T>(key: string, limit: number | undefined, fn: () => Promise<T>): Promise<T> {
  if (!limit || limit < 1) return fn();
  let g = gates.get(key);
  if (!g) gates.set(key, (g = { active: 0, waiting: [] }));
  const gate = g;
  if (gate.active >= limit) await new Promise<void>((resolve) => gate.waiting.push(resolve));
  gate.active++;
  try {
    return await fn();
  } finally {
    gate.active--;
    gate.waiting.shift()?.();
  }
}

/** One structured call against one endpoint, waiting for a free slot when the endpoint has a limit. */
export function callEndpoint(
  e: Endpoint,
  args: { system: string; parts: ModelPart[]; schema: Record<string, unknown>; temperature: number },
  fetchImpl: Fetch = fetch,
): Promise<unknown> {
  return withGate(e.baseUrl, e.concurrency, () => send(e, args, fetchImpl));
}

async function send(
  e: Endpoint,
  args: { system: string; parts: ModelPart[]; schema: Record<string, unknown>; temperature: number },
  fetchImpl: Fetch = fetch,
): Promise<unknown> {
  const key = `${e.baseUrl}|${e.model}`;
  const withTemperature = !noTemperature.has(key);
  let res: Response;
  try {
    res = await fetchImpl(`${e.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(e.apiKey ? { Authorization: `Bearer ${e.apiKey}` } : {}), ...e.headers },
      body: JSON.stringify({
        model: e.model,
        messages: messages(args.system, args.parts),
        ...(withTemperature ? { temperature: args.temperature } : {}),
        max_tokens: e.maxTokens ?? DEFAULT_MAX_TOKENS,
        response_format: { type: "json_schema", json_schema: { name: "reply", schema: args.schema } },
        ...e.extra,
      }),
      signal: AbortSignal.timeout(e.timeoutMs),
    });
  } catch (err) {
    throw new ModelError(`${e.name} didn't answer: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 404 && withTemperature && NO_ENDPOINTS.test(text)) {
      noTemperature.add(key);
      return send(e, args, fetchImpl);
    }
    throw new ModelError(`${e.name} returned ${res.status}: ${text.slice(0, 300)}`);
  }
  const body = (await res.json()) as { choices?: { message?: { content?: string | null } }[]; error?: { message?: string } };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new ModelError(`${e.name} returned no content${body.error?.message ? `: ${body.error.message}` : ""}`);
  return parseJsonReply(content);
}

/**
 * Tries each endpoint in order and returns the first answer. `label` names the one that answered,
 * so "Written by" on the Captions screen tells you whether the AI box or OpenRouter wrote it.
 */
export function modelChain(endpoints: Endpoint[], fetchImpl: Fetch = fetch): JsonModel {
  if (!endpoints.length) throw new ModelError("No model is set up: add LLM_BASE_URL (the AI box) or OPENROUTER_API_KEY");
  const model: JsonModel = {
    label: `${endpoints[0].name} (${endpoints[0].model})`,
    async generateJson(args) {
      const errors: string[] = [];
      for (const e of endpoints) {
        try {
          const out = await callEndpoint(e, args, fetchImpl);
          model.label = `${e.name} (${e.model})`;
          return out;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          errors.push(message);
          if (e !== endpoints.at(-1)) console.warn(`${message}; trying ${endpoints[endpoints.indexOf(e) + 1].name}`);
        }
      }
      throw new ModelError(errors.join(" · "));
    },
  };
  return model;
}
