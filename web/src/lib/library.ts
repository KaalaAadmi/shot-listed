import "server-only";
import { eq, inArray } from "drizzle-orm";
import { HttpError } from "./auth.ts";
import { DEFAULT_CONTENT_HISTORY, DEFAULT_CREATOR_PROFILE, DEFAULT_SYSTEM_PROMPT } from "./captions/default-voice.ts";
import type { HashtagPlacement } from "./captions/instagram-format.ts";
import { db, schema } from "./db.ts";
import { findAsset, getAsset, immichKind, listAssets, smartSearch, uploadAsset, type ImmichAsset } from "./immich.ts";
import { assetView } from "./immich-rules.ts";
import type { AssetView, Settings, SettingsData } from "./types.ts";

// The library is your Immich timeline (or one album, with IMMICH_LIBRARY_ALBUM_ID). Immich backs up,
// thumbnails, transcodes and searches it; ShotListed only remembers which items you left out of plans.

// ---------- Settings ----------

export async function getSettings(): Promise<Settings> {
  const [row] = await db().select().from(schema.settings).where(eq(schema.settings.id, "app"));
  return { ...(row?.data ?? {}), updatedAt: row?.updatedAt ?? new Date(0) };
}

/** Your caption voice, falling back to the v3.0 prompt and history you gave. */
export function captionVoice(s: SettingsData) {
  return {
    systemPrompt: s.captionSystemPrompt?.trim() ? s.captionSystemPrompt : DEFAULT_SYSTEM_PROMPT,
    contentHistory: s.captionContentHistory?.trim() ? s.captionContentHistory : DEFAULT_CONTENT_HISTORY,
    systemPromptIsDefault: !s.captionSystemPrompt?.trim(),
    contentHistoryIsDefault: !s.captionContentHistory?.trim(),
    creatorProfile: s.creatorProfile?.trim() ? s.creatorProfile : DEFAULT_CREATOR_PROFILE,
    creatorProfileIsDefault: !s.creatorProfile?.trim(),
  };
}

/** `null` clears a field, which restores its default. */
export type SettingsPatch = {
  captionSystemPrompt?: string | null;
  captionContentHistory?: string | null;
  hashtagPlacement?: HashtagPlacement;
  blankLineBeforeHashtags?: boolean;
  checkDescriptionFirst?: boolean;
  creatorProfile?: string | null;
};

export async function updateSettings(patch: SettingsPatch): Promise<Settings> {
  await db().transaction(async (tx) => {
    const [row] = await tx.select().from(schema.settings).where(eq(schema.settings.id, "app")).for("update");
    const data: Record<string, unknown> = { ...(row?.data ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (v === null) delete data[k];
      else data[k] = v;
    }
    await tx
      .insert(schema.settings)
      .values({ id: "app", data, updatedAt: new Date() })
      .onConflictDoUpdate({ target: schema.settings.id, set: { data, updatedAt: new Date() } });
  });
  return getSettings();
}

// ---------- Library ----------

async function excludedAmong(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db()
    .select({ id: schema.libraryFlags.assetId })
    .from(schema.libraryFlags)
    .where(inArray(schema.libraryFlags.assetId, ids));
  return new Set(rows.map((r) => r.id));
}

export async function viewsOf(assets: ImmichAsset[]): Promise<AssetView[]> {
  const out = await excludedAmong(assets.map((a) => a.id));
  return assets.map((a) => assetView(a, out.has(a.id)));
}

export type ListOptions = { kind?: "photo" | "video"; q?: string; page?: number; limit: number };

/** Newest first, or Immich's smart search when `q` is set. `nextPage` goes back as `page`. */
export async function listLibrary(o: ListOptions): Promise<{ items: AssetView[]; nextPage: number | null }> {
  const opts = { kind: o.kind, page: o.page, size: o.limit };
  const r = o.q ? await smartSearch(o.q, opts) : await listAssets(opts);
  const next = r.nextPage ? Number(r.nextPage) : NaN;
  return { items: await viewsOf(r.items), nextPage: Number.isFinite(next) ? next : null };
}

export async function getItem(id: string): Promise<AssetView> {
  const [v] = await viewsOf([await getAsset(id)]);
  return v;
}

/** Never use in plans (or allow again). */
export async function setExcluded(id: string, excluded: boolean): Promise<AssetView> {
  const asset = await findAsset(id);
  if (!asset) throw new HttpError(404, "That isn't in Immich any more");
  if (excluded) {
    await db().insert(schema.libraryFlags).values({ assetId: id }).onConflictDoNothing();
  } else {
    await db().delete(schema.libraryFlags).where(eq(schema.libraryFlags.assetId, id));
  }
  return assetView(asset, excluded);
}

/**
 * The `limit` closest library items for a description, best first, skipping ones you left out.
 * Immich's smart search ranks by CLIP similarity; the clip grader then judges them by eye.
 */
export async function nearest(text: string, limit: number, kind?: "photo" | "video"): Promise<ImmichAsset[]> {
  const { items } = await smartSearch(text, { size: limit * 2, kind });
  const out = await excludedAmong(items.map((a) => a.id));
  return items.filter((a) => !out.has(a.id)).slice(0, limit);
}

/** A video you pick as a final cut, take or hand-picked reel: must exist and be a video. */
export async function requireVideo(id: string): Promise<ImmichAsset> {
  const a = await findAsset(id);
  if (!a) throw new HttpError(404, "That video isn't in Immich");
  if (immichKind(a) !== "video") throw new HttpError(400, "Pick a video, not a photo");
  return a;
}

/** For when the phone hasn't backed a file up yet: send it to Immich through ShotListed. */
export async function upload(file: Blob, filename: string, lastModified: number | null): Promise<AssetView> {
  const id = await uploadAsset(file, filename, new Date(lastModified ?? Date.now()));
  return getItem(id);
}
