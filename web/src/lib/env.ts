import "server-only";
import { z } from "zod";

// Read lazily so `next build` works without secrets; each route validates on first use.
// deploy/.env.example lists the same variables with notes.
const route = z.enum(["auto", "local", "cloud"]).default("auto");

const schema = z.object({
  // Your shared PostgreSQL, a database of ShotListed's own: postgres://shotlisted:…@postgres:5432/shotlisted
  DATABASE_URL: z.string().min(1),

  // Immich (v3) on the homelab network, and an API key from Account settings → API keys.
  // The key never leaves the server; the browser gets thumbnails and video through /api/media.
  IMMICH_URL: z.string().url(),
  IMMICH_API_KEY: z.string().min(1),
  // Where you open Immich yourself (its Tailscale name), for "Open in Immich" links. Defaults to IMMICH_URL.
  IMMICH_PUBLIC_URL: z.string().url().optional(),
  // Optional: only this album counts as your library. Unset means every photo and video in your timeline.
  IMMICH_LIBRARY_ALBUM_ID: z.string().uuid().optional(),

  // The only Clerk user allowed into the app.
  OWNER_USER_ID: z.string().min(1),
  // Tokens for non-browser clients. Generate with `openssl rand -hex 32`.
  SHORTCUT_TOKEN: z.string().min(32),
  HOST_TOKEN: z.string().min(32),

  // Models. "local" is the AI box (any OpenAI-compatible server: llama.cpp, Ollama, LM Studio, vLLM).
  // "cloud" is OpenRouter. Each role picks auto (local, then cloud if local fails), local or cloud.
  LLM_BASE_URL: z.string().url().optional(),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_WRITER_MODEL: z.string().min(1).default("writer"),
  LLM_VISION_MODEL: z.string().min(1).default("vision"),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  OPENROUTER_WRITER_MODEL: z.string().min(1).default("anthropic/claude-sonnet-5.5"),
  OPENROUTER_VISION_MODEL: z.string().min(1).default("google/gemini-3.8-flash"),
  // The AI box: how many calls at once (match llama-server's --parallel) and how long one may take.
  LLM_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  LLM_TIMEOUT_SECONDS: z.coerce.number().int().min(30).max(3600).default(600),
  // Longest reply allowed. OpenRouter checks your balance against this before each call.
  LLM_MAX_TOKENS: z.coerce.number().int().min(1024).max(65536).default(8192),
  MODEL_ROUTE_WRITER: route,
  MODEL_ROUTE_VISION: route,

  // Optional: keep the Board in step with a board in your self-hosted Kan (both ways). An API key from
  // Kan → Settings → API. KAN_WORKSPACE is a workspace's slug or ID (default: your first workspace).
  KAN_URL: z.string().url().default("http://kan:3000"),
  KAN_API_KEY: z.string().min(1).optional(),
  KAN_WORKSPACE: z.string().min(1).optional(),
  KAN_BOARD: z.string().min(1).max(100).default("ShotListed"),

  // Optional: stock footage for beats nothing in your library fits. Free key at pexels.com/api.
  PEXELS_API_KEY: z.string().min(1).optional(),
  // Optional: an ntfy topic (a long random name); your phone buzzes when a verdict is in. NTFY_URL for a self-hosted ntfy.
  NTFY_TOPIC: z.string().min(8).optional(),
  NTFY_URL: z.string().url().default("https://ntfy.sh"),
  // Where you open ShotListed, for links in notifications.
  APP_URL: z.string().url().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    // `KEY=` in an env file means "not set yet", not an empty value.
    const set = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== ""));
    const parsed = schema.safeParse(set);
    if (!parsed.success) {
      const missing = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`ShotListed is missing or has invalid env vars: ${missing}`);
    }
    cached = parsed.data;
  }
  return cached;
}
