import "server-only";
import { env } from "./env.ts";
import { immichKind, durationSeconds, type ImmichAsset } from "./immich-rules.ts";

// Immich (v3) is where every photo and video lives: your library, your exported reels and your takes.
// ShotListed talks to its API with a server-side key; the browser never sees the key or Immich itself.
// Endpoints: https://api.immich.app (search/metadata, search/smart, assets, albums).

export class ImmichError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type { ImmichAsset };
export { durationSeconds, immichKind };

function base(): string {
  return `${env().IMMICH_URL.replace(/\/$/, "")}/api`;
}

async function call(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 30_000, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${base()}${path}`, {
      ...rest,
      headers: { "x-api-key": env().IMMICH_API_KEY, Accept: "application/json", ...rest.headers },
      signal: rest.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ImmichError(502, `Immich didn't answer: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    // v3 errors: {"message": "...", "errors": [...]}, with the correlation ID in X-Correlation-ID.
    const text = await res.text().catch(() => "");
    throw new ImmichError(res.status, `Immich ${res.status} on ${path}: ${text.slice(0, 300)} (correlation ${res.headers.get("x-correlation-id") ?? "none"})`);
  }
  return res;
}

async function json<T>(path: string, body?: unknown): Promise<T> {
  const res = await call(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

type SearchPage = { assets: { items: ImmichAsset[]; nextPage: string | null; total: number; count: number } };

export type SearchOptions = { kind?: "photo" | "video"; page?: number; size: number };

/** Filters every search shares: your timeline (not archived, hidden or locked), optionally one album. */
function scope(o: SearchOptions) {
  const album = env().IMMICH_LIBRARY_ALBUM_ID;
  return {
    size: o.size,
    page: o.page ?? 1,
    visibility: "timeline",
    ...(o.kind ? { type: o.kind === "video" ? "VIDEO" : "IMAGE" } : {}),
    ...(album ? { albumIds: [album] } : {}),
  };
}

/** Newest first. `nextPage` is Immich's own cursor (a page number as a string). */
export async function listAssets(o: SearchOptions): Promise<{ items: ImmichAsset[]; nextPage: string | null }> {
  const r = await json<SearchPage>("/search/metadata", { ...scope(o), order: "desc", withExif: false });
  return { items: r.assets.items, nextPage: r.assets.nextPage };
}

/** Immich's CLIP search: closest first. */
export async function smartSearch(query: string, o: SearchOptions): Promise<{ items: ImmichAsset[]; nextPage: string | null }> {
  const r = await json<SearchPage>("/search/smart", { ...scope(o), query });
  return { items: r.assets.items, nextPage: r.assets.nextPage };
}

export async function getAsset(id: string): Promise<ImmichAsset> {
  return json<ImmichAsset>(`/assets/${encodeURIComponent(id)}`);
}

/** Null when the asset is gone (deleted or trashed in Immich). */
export async function findAsset(id: string): Promise<ImmichAsset | null> {
  try {
    const a = await getAsset(id);
    return a.isTrashed ? null : a;
  } catch (err) {
    if (err instanceof ImmichError && (err.status === 404 || err.status === 400)) return null;
    throw err;
  }
}

/** A JPEG preview (about 1440 px) for the vision model; Immich's small thumbnails are WebP, which some local models can't read. */
export async function previewImage(id: string): Promise<{ mimeType: string; base64: string }> {
  const res = await call(`/assets/${encodeURIComponent(id)}/thumbnail?size=preview`, { headers: { Accept: "image/*" } });
  return { mimeType: res.headers.get("content-type")?.split(";")[0] || "image/jpeg", base64: Buffer.from(await res.arrayBuffer()).toString("base64") };
}

export type MediaKind = "thumbnail" | "preview" | "video" | "original";

const MEDIA_PATH: Record<MediaKind, (id: string) => string> = {
  thumbnail: (id) => `/assets/${id}/thumbnail?size=thumbnail`,
  preview: (id) => `/assets/${id}/thumbnail?size=preview`,
  video: (id) => `/assets/${id}/video/playback`,
  original: (id) => `/assets/${id}/original`,
};

const PASS_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified", "content-disposition"];

/**
 * Streams a thumbnail, video or original from Immich to the browser. Range requests pass through,
 * so videos seek and Safari plays them.
 */
export async function proxyMedia(id: string, kind: MediaKind, req: Request): Promise<Response> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("Not found", { status: 404 });
  const range = req.headers.get("range");
  let res: Response;
  try {
    res = await fetch(`${base()}${MEDIA_PATH[kind](id)}`, {
      headers: { "x-api-key": env().IMMICH_API_KEY, ...(range ? { Range: range } : {}) },
      signal: req.signal,
    });
  } catch {
    return new Response("Immich didn't answer", { status: 502 });
  }
  if (!res.ok && res.status !== 206) return new Response(null, { status: res.status === 404 ? 404 : 502 });
  const headers = new Headers();
  for (const h of PASS_HEADERS) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  // Thumbnails never change for an asset ID; let the browser keep them.
  headers.set("cache-control", kind === "thumbnail" || kind === "preview" ? "private, max-age=86400" : "private, max-age=0");
  return new Response(res.body, { status: res.status, headers });
}

/** Adds a file to Immich (as if your phone backed it up). Returns the asset ID; a file Immich already has returns the existing one. */
export async function uploadAsset(file: Blob, filename: string, takenAt: Date): Promise<string> {
  const form = new FormData();
  form.set("assetData", file, filename);
  form.set("filename", filename);
  form.set("fileCreatedAt", takenAt.toISOString());
  form.set("fileModifiedAt", takenAt.toISOString());
  const res = await call("/assets", { method: "POST", body: form, timeoutMs: 10 * 60_000 });
  const body = (await res.json()) as { id: string; status: "created" | "replaced" | "duplicate" };
  return body.id;
}

/** For Settings: is Immich reachable with this key, and which version is it? */
export async function immichStatus(): Promise<{ ok: boolean; version: string | null; error: string | null }> {
  try {
    const v = await json<{ major: number; minor: number; patch: number }>("/server/version");
    await json("/users/me"); // proves the key works, not just that the server is up
    return { ok: true, version: `v${v.major}.${v.minor}.${v.patch}`, error: null };
  } catch (err) {
    return { ok: false, version: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Where you open an asset or album in Immich yourself. */
export function immichLink(path: string): string {
  const e = env();
  return `${(e.IMMICH_PUBLIC_URL ?? e.IMMICH_URL).replace(/\/$/, "")}${path}`;
}
