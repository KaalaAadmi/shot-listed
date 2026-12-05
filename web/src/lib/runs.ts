import "server-only";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "./db.ts";
import type { RunRow } from "./schema.ts";
import type { RunStep, RunStepStatus } from "./types.ts";

// A run is the list of steps behind one progress bar (and the pipeline diagram). The web app
// and the worker both report into it; docs/TRD.md §3.5.

const TERMINAL: RunStepStatus[] = ["done", "skipped", "failed"];
const { runs } = schema;

export const stepsOf = (names: string[]): RunStep[] => names.map((name) => ({ name, status: "waiting" }));

export async function startRun(kind: RunRow["kind"], subjectId: string, names: string[]): Promise<string> {
  const id = randomUUID();
  await db().insert(runs).values({ id, kind, subjectId, steps: stepsOf(names) });
  return id;
}

/** Starts the steps over (a retry). */
export async function resetRun(runId: string, names: string[]): Promise<void> {
  await db().update(runs).set({ steps: stepsOf(names), finishedAt: null, updatedAt: new Date() }).where(eq(runs.id, runId));
}

export type StepEvent = { status: RunStepStatus; summary?: string; error?: string };

/** Pure: one step's new state. Unknown step names leave the list as it was. */
export function applyStep(steps: RunStep[], name: string, e: StepEvent, now: Date): RunStep[] {
  const at = now.toISOString();
  return steps.map((s) =>
    s.name !== name
      ? s
      : {
          ...s,
          status: e.status,
          ...(e.status === "running" ? { startedAt: at } : {}),
          ...(TERMINAL.includes(e.status) ? { finishedAt: at } : {}),
          ...(e.summary !== undefined ? { summary: e.summary.slice(0, 300) } : {}),
          ...(e.error !== undefined ? { error: e.error.slice(0, 300) } : {}),
        },
  );
}

/** Unknown runs or steps are ignored: an event for a run that has been forgotten is not an error. */
export async function recordStep(runId: string, name: string, e: StepEvent): Promise<void> {
  const now = new Date();
  // Row lock: the web app and the worker can report into the same run at once.
  await db().transaction(async (tx) => {
    const [run] = await tx.select().from(runs).where(eq(runs.id, runId)).for("update");
    if (!run) return;
    const steps = applyStep(run.steps, name, e, now);
    const finished = steps.every((s) => TERMINAL.includes(s.status));
    await tx.update(runs).set({ steps, updatedAt: now, ...(finished ? { finishedAt: now } : {}) }).where(eq(runs.id, runId));
  });
}

export async function getRuns(ids: string[]): Promise<Map<string, RunStep[]>> {
  const wanted = ids.filter(Boolean);
  if (!wanted.length) return new Map();
  const rows = await db().select({ id: runs.id, steps: runs.steps }).from(runs).where(inArray(runs.id, wanted));
  return new Map(rows.map((r) => [r.id, r.steps]));
}

/** The step that is running, else the next one waiting; for marking a failure. */
export async function currentStep(runId: string): Promise<string | null> {
  const [run] = await db().select({ steps: runs.steps }).from(runs).where(eq(runs.id, runId));
  const step = run?.steps.find((s) => s.status === "running") ?? run?.steps.find((s) => s.status === "waiting");
  return step?.name ?? null;
}
