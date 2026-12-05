import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import type { PgTable, PgUpdateSetSource } from "drizzle-orm/pg-core";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "./env.ts";
import * as schema from "./schema.ts";

// One pool for the whole server (the web app is a long-running container, not serverless functions).
// Tests swap in PGlite with useDb().

export type Db = PostgresJsDatabase<typeof schema>;

/** What `.set()` takes: column values or SQL (jsonb appends, counters). */
export type Patch<T extends PgTable> = PgUpdateSetSource<T>;

const globalForDb = globalThis as unknown as { _db?: Db; _cleanedAt?: number };

export function db(): Db {
  globalForDb._db ??= drizzle(postgres(env().DATABASE_URL, { max: 10, onnotice: () => undefined }), { schema });
  return globalForDb._db;
}

/** For tests: use this database instead (any drizzle Postgres driver with the same schema). */
export function useDb(d: unknown): void {
  globalForDb._db = d as Db;
}

export { schema };

/**
 * Forgets finished jobs and runs, and Pexels searches, after 30 days.
 * Called from the worker's claim; runs at most hourly.
 */
export async function cleanupIfDue(now = Date.now()): Promise<void> {
  if (now - (globalForDb._cleanedAt ?? 0) < 3600_000) return;
  globalForDb._cleanedAt = now;
  const cutoff = new Date(now - 30 * 86400_000);
  const d = db();
  await d.delete(schema.jobs).where(and(eq(schema.jobs.status, "done"), lt(schema.jobs.updatedAt, cutoff)));
  await d.delete(schema.runs).where(lt(schema.runs.finishedAt, cutoff));
  await d.delete(schema.stock).where(lt(schema.stock.fetchedAt, cutoff));
}

/** `jsonb || value`: appends to a jsonb array column. */
export const appendJson = (column: unknown, items: unknown[]) => sql`${column} || ${JSON.stringify(items)}::jsonb`;
