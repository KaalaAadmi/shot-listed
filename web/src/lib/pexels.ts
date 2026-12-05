import "server-only";
import { eq } from "drizzle-orm";
import { db, schema } from "./db.ts";
import { env } from "./env.ts";
import type { StockResult } from "./schema.ts";

type PexelsVideo = { id: number; url: string; duration: number; width: number; height: number; user: { name: string } };

/**
 * Vertical stock clips for a search, cached for 30 days by query (Pexels allows 200 requests an hour).
 * Empty when there is no key, so plans simply fall back to Film it cards.
 */
export async function searchStock(query: string): Promise<StockResult[]> {
  const key = env().PEXELS_API_KEY;
  if (!key || !query.trim()) return [];
  const id = `${query.toLowerCase().trim()}|portrait`;
  const [cached] = await db().select().from(schema.stock).where(eq(schema.stock.id, id));
  if (cached) return cached.results;
  const res = await fetch(`https://api.pexels.com/videos/search?${new URLSearchParams({ query, orientation: "portrait", per_page: "5" })}`, {
    headers: { Authorization: key },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Pexels returned ${res.status}`);
  const body = (await res.json()) as { videos?: PexelsVideo[] };
  const results = (body.videos ?? []).map((v) => ({
    pexelsId: v.id,
    url: v.url,
    credit: `Video by ${v.user.name} on Pexels`,
    duration: v.duration,
    width: v.width,
    height: v.height,
  }));
  await db()
    .insert(schema.stock)
    .values({ id, results, fetchedAt: new Date() })
    .onConflictDoUpdate({ target: schema.stock.id, set: { results, fetchedAt: new Date() } });
  return results;
}
