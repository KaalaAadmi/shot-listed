import "server-only";
import { HttpError } from "./auth.ts";
import type { JsonModel } from "./captions/model.ts";
import { env } from "./env.ts";
import { modelChain, type Endpoint } from "./llm.ts";

// Two roles:
//  - writer: captions, plan writing, plan chat, the viability judge, the idea coach and brief maker.
//  - vision: grading library thumbnails, folding long chats (cheap jobs).
// The worker uses the same variables for describing reels, analysing shared reels and checking takes.
// Each role's MODEL_ROUTE_* is auto (the AI box, then OpenRouter if the box fails), local or cloud.

type Role = "writer" | "vision";

function endpoints(role: Role): Endpoint[] {
  const e = env();
  const route = role === "writer" ? e.MODEL_ROUTE_WRITER : e.MODEL_ROUTE_VISION;
  const local: Endpoint | null = e.LLM_BASE_URL
    ? {
        name: "AI box",
        baseUrl: e.LLM_BASE_URL,
        apiKey: e.LLM_API_KEY,
        model: role === "writer" ? e.LLM_WRITER_MODEL : e.LLM_VISION_MODEL,
        // Counted from when the call leaves the queue: a model swap plus 16 frames can take minutes.
        timeoutMs: e.LLM_TIMEOUT_SECONDS * 1000,
        maxTokens: e.LLM_MAX_TOKENS,
        concurrency: e.LLM_CONCURRENCY,
      }
    : null;
  const cloud: Endpoint | null = e.OPENROUTER_API_KEY
    ? {
        name: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: e.OPENROUTER_API_KEY,
        model: role === "writer" ? e.OPENROUTER_WRITER_MODEL : e.OPENROUTER_VISION_MODEL,
        timeoutMs: 120_000,
        maxTokens: e.LLM_MAX_TOKENS,
        extra: { provider: { require_parameters: true } },
        headers: { "X-Title": "ShotListed" },
      }
    : null;
  const chain = route === "local" ? [local] : route === "cloud" ? [cloud] : [local, cloud];
  return chain.filter((x): x is Endpoint => !!x);
}

function model(role: Role): JsonModel {
  const list = endpoints(role);
  if (!list.length) {
    const route = role === "writer" ? env().MODEL_ROUTE_WRITER : env().MODEL_ROUTE_VISION;
    const need = route === "local" ? "LLM_BASE_URL (the AI box)" : route === "cloud" ? "OPENROUTER_API_KEY" : "LLM_BASE_URL or OPENROUTER_API_KEY";
    throw new HttpError(503, `No ${role} model: add ${need} to the web app's environment`);
  }
  return modelChain(list);
}

/** Writes captions, plans, chats, scores. */
export const captionWriter = (): JsonModel => model("writer");

/** Looks at thumbnails and does cheap jobs. */
export const visionModel = (): JsonModel => model("vision");

/** For Settings: which models are configured and whether the AI box answers. */
export async function modelStatus() {
  const e = env();
  let local: "not set" | "online" | "offline" = "not set";
  if (e.LLM_BASE_URL) {
    local = await fetch(`${e.LLM_BASE_URL.replace(/\/$/, "")}/models`, {
      headers: e.LLM_API_KEY ? { Authorization: `Bearer ${e.LLM_API_KEY}` } : {},
      signal: AbortSignal.timeout(4000),
    })
      .then((r) => (r.ok ? "online" : "offline"))
      .catch(() => "offline" as const);
  }
  return {
    local,
    cloud: e.OPENROUTER_API_KEY ? "set" : "not set",
    writer: { route: e.MODEL_ROUTE_WRITER, local: e.LLM_WRITER_MODEL, cloud: e.OPENROUTER_WRITER_MODEL },
    vision: { route: e.MODEL_ROUTE_VISION, local: e.LLM_VISION_MODEL, cloud: e.OPENROUTER_VISION_MODEL },
  };
}
