import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema, type Db } from "./db.ts";
import type { JobRow } from "./schema.ts";
import type { JobType } from "./types.ts";

// Jobs the worker (pipeline/) runs. The worker never connects to Postgres; it claims jobs
// through /api/host/jobs/* (docs/TRD.md §3.5).

const LEASE_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 3;

const { jobs } = schema;

export async function enqueue(type: JobType, payload: Record<string, unknown>, runId?: string, d: Db = db()): Promise<string> {
  const id = randomUUID();
  await d.insert(jobs).values({ id, type, payload, status: "queued", attempts: 0, runId: runId ?? null });
  return id;
}

/**
 * The oldest queued job, leased for 10 minutes; null when there is nothing to do.
 * FOR UPDATE SKIP LOCKED lets two workers claim at once without taking the same job.
 */
export async function claim(now = new Date()): Promise<JobRow | null> {
  const d = db();
  // A worker that died mid-job leaves an expired lease: try again, up to MAX_ATTEMPTS.
  const expired = and(eq(jobs.status, "running"), lt(jobs.leaseUntil, now));
  await d.update(jobs).set({ status: "failed", error: "Lease expired", leaseUntil: null, updatedAt: now }).where(and(expired, gte(jobs.attempts, MAX_ATTEMPTS)));
  await d.update(jobs).set({ status: "queued", leaseUntil: null, updatedAt: now }).where(expired);
  const next = d
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.status, "queued"))
    .orderBy(jobs.createdAt)
    .limit(1)
    .for("update", { skipLocked: true });
  const [job] = await d
    .update(jobs)
    .set({ status: "running", leaseUntil: new Date(now.getTime() + LEASE_MS), attempts: sql`${jobs.attempts} + 1`, updatedAt: now })
    .where(eq(jobs.id, sql`(${next})`))
    .returning();
  return job ?? null;
}

/** False when the job isn't running (finished, or the lease passed and it was handed on). */
export async function heartbeat(id: string, now = new Date()): Promise<boolean> {
  const res = await db()
    .update(jobs)
    .set({ leaseUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now })
    .where(and(eq(jobs.id, id), eq(jobs.status, "running")))
    .returning({ id: jobs.id });
  return res.length === 1;
}

export async function complete(id: string): Promise<void> {
  await db().update(jobs).set({ status: "done", leaseUntil: null, updatedAt: new Date() }).where(eq(jobs.id, id));
}

/** Requeues until MAX_ATTEMPTS, then gives up. Returns the job as it now stands. */
export async function fail(id: string, error: string): Promise<JobRow | null> {
  const [job] = await db()
    .update(jobs)
    .set({
      status: sql`case when ${jobs.attempts} >= ${MAX_ATTEMPTS} then 'failed' else 'queued' end`,
      error: error.slice(0, 1000),
      leaseUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(jobs.id, id))
    .returning();
  return job ?? null;
}
