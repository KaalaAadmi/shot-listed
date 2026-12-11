import "server-only";
import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { HttpError } from "./auth.ts";
import { db, schema, type Patch } from "./db.ts";
import { analysisSchema, checkConcept, type Concept, type Viability, conceptText, judgeSchema, reelUrl, shortcodeOf, viabilityOf } from "./inspiration-rules.ts";
import { enqueue } from "./jobs.ts";
import { captionVoice, getSettings, requireVideo } from "./library.ts";
import { captionWriter } from "./models.ts";
import { notify } from "./notify.ts";
import { createPlan, recentFormats } from "./plans.ts";
import { promptStamp, renderPrompt } from "./prompts.ts";
import { currentStep, getRuns, recordStep, resetRun, startRun } from "./runs.ts";
import type { InspirationRow } from "./schema.ts";
import type { InspirationMeta, InspirationView } from "./types.ts";

// Shared reels: the Shortcut sends a link; the worker downloads it to the K8 Plus and watches it (jobs
// `ingest-inspiration` and `analyse-inspiration`); this file saves the analysis, scores it and keeps the
// Inbox in step. If Instagram won't hand the reel over, you save it to your phone and pick it from Immich.
// Rules for the score are in inspiration-rules.ts.

const { inspirations } = schema;
const STEPS = ["Downloading", "Watching", "Scoring"];
const LABEL = { make: "Make now", twist: "Make with a twist", skip: "Skip" } as const;

// ---------- Sharing ----------

/** A link from the Shortcut or the Inbox, or a video you picked from Immich (`assetId`). */
export async function share(input: { url?: string; assetId?: string; note: string }): Promise<{ id: string; existing: boolean }> {
  const note = input.note.trim();
  const id = randomUUID();
  let row: typeof inspirations.$inferInsert;
  if (input.assetId) {
    const asset = await requireVideo(input.assetId);
    const [existing] = await db().select({ id: inspirations.id }).from(inspirations).where(eq(inspirations.immichAssetId, asset.id));
    if (existing) return { id: existing.id, existing: true };
    row = { id, source: "upload", note, status: "analysing", immichAssetId: asset.id, runId: "" };
  } else {
    const shortcode = shortcodeOf(input.url ?? "");
    if (!shortcode) throw new HttpError(400, "That doesn't look like an Instagram reel link");
    const [existing] = await db().select({ id: inspirations.id }).from(inspirations).where(eq(inspirations.shortcode, shortcode));
    if (existing) return { id: existing.id, existing: true };
    row = { id, url: reelUrl(shortcode), shortcode, source: "share", note, status: "queued", runId: "" };
  }

  row.runId = await startRun("inspiration", id, STEPS);
  await db().insert(inspirations).values(row);
  if (row.source === "upload") {
    await recordStep(row.runId, "Downloading", { status: "skipped", summary: "Picked from Immich" });
    await enqueue("analyse-inspiration", { inspirationId: id }, row.runId);
  } else {
    await enqueue("ingest-inspiration", { inspirationId: id }, row.runId);
  }
  return { id, existing: false };
}

async function load(id: string): Promise<InspirationRow> {
  const [row] = await db().select().from(inspirations).where(eq(inspirations.id, id));
  if (!row) throw new HttpError(404, "Not found");
  return row;
}

const set = (id: string, patch: Patch<typeof inspirations>) =>
  db().update(inspirations).set({ ...patch, updatedAt: new Date() }).where(eq(inspirations.id, id));

// ---------- What the worker reports ----------

export async function forHost(id: string) {
  const d = await load(id);
  return { url: d.url, note: d.note, videoFile: d.videoFile, immichAssetId: d.immichAssetId, meta: d.meta, runId: d.runId };
}

/** The reel is on the worker's disk: remember where, and queue the watching. */
export async function recordIngested(id: string, videoFile: string, meta: InspirationMeta): Promise<void> {
  const d = await load(id);
  await set(id, { videoFile, meta, status: "analysing", error: null });
  await recordStep(d.runId, "Downloading", { status: "done", summary: meta.creator ? `From @${meta.creator}` : undefined });
  await enqueue("analyse-inspiration", { inspirationId: id }, d.runId);
}

/** The worker watched the reel. Save what it saw, then score it. */
export async function recordAnalysis(id: string, raw: unknown): Promise<void> {
  const d = await load(id);
  const parsed = analysisSchema.parse(raw);
  const concept = checkConcept(parsed.concept, d.meta?.audio.title ?? "unknown");
  await set(id, { analysis: { ...parsed, concept }, concept, analysisPrompt: promptStamp("inspiration-analysis") });
  await recordStep(d.runId, "Watching", { status: "done", summary: concept.format });
  await score(id);
}

const statsText = (m: InspirationMeta | null) => {
  const n = (v: number | null | undefined) => (v == null ? "unknown" : v.toLocaleString("en"));
  return m ? `Views ${n(m.views)} · Likes ${n(m.likes)} · Comments ${n(m.comments)} · Shares unknown` : "";
};

/** What the judge knows about where the concept came from, besides the concept itself. */
export type JudgeContext = { note?: string | null; creatorCaption?: string | null; stats?: string };

/** The viability judge for a concept, from someone else's reel or your own idea. Shared with ideas. One model call. */
export async function judge(concept: Concept, source: "other" | "own", ctx: JudgeContext = {}): Promise<{ viability: Viability; prompt: string }> {
  const voice = captionVoice(await getSettings());
  const caption = ctx.creatorCaption?.trim();
  const p = renderPrompt("viability-judge", {
    creatorProfile: voice.creatorProfile,
    contentHistory: voice.contentHistory,
    recentFormats: await recentFormats(),
    source: source === "other" ? "Someone else's reel I saved" : "My own idea",
    note: ctx.note?.trim() || "(none)",
    creatorCaption: caption ? (caption.length > 600 ? `${caption.slice(0, 600)}…` : caption) : "(none)",
    concept: conceptText(concept),
    stats: ctx.stats ?? "",
  });
  const raw = await captionWriter().generateJson({ system: p.system, parts: [{ text: p.user }], schema: p.schema, temperature: p.temperature });
  return { viability: viabilityOf(judgeSchema.parse(raw), source), prompt: p.prompt };
}

/** Judges the saved concept. Never throws: a failure is written to the reel for Retry. Safe to run again. */
export async function score(id: string): Promise<void> {
  const d = await load(id);
  if (!d.concept) throw new HttpError(409, "Not watched yet");
  try {
    await recordStep(d.runId, "Scoring", { status: "running" });
    const { viability, prompt } = await judge(d.concept, "other", { note: d.note, creatorCaption: d.meta?.caption, stats: statsText(d.meta) });
    await set(id, { viability, viabilityPrompt: prompt, status: viability.verdict === "skip" ? "skipped" : "scored", error: null });
    await recordStep(d.runId, "Scoring", { status: "done", summary: `${viability.score} · ${LABEL[viability.verdict]}` });
    await notify(`${LABEL[viability.verdict]} (${viability.score}): ${d.concept.title}. ${viability.reason}`, "/inbox");
  } catch (err) {
    console.error(`Scoring ${id} failed:`, err);
    await markFailed(id, err instanceof Error ? err.message : String(err));
  }
}

/** The step that was running (or next) fails, and the Inbox shows Retry. */
export async function markFailed(id: string, error: string): Promise<void> {
  const [d] = await db().select().from(inspirations).where(eq(inspirations.id, id));
  if (!d) return;
  await set(id, { status: "failed", error: error.slice(0, 300) });
  const step = await currentStep(d.runId);
  if (step) await recordStep(d.runId, step, { status: "failed", error: error.slice(0, 300) });
}

// ---------- What you do ----------

const hasVideo = (d: Pick<InspirationRow, "videoFile" | "immichAssetId">) => !!(d.videoFile || d.immichAssetId);

/** Retry picks up where it stopped: judge again, watch again, or download again. */
export async function retry(id: string): Promise<void> {
  const d = await load(id);
  if (d.status !== "failed") throw new HttpError(409, "Nothing to retry");
  await resetRun(d.runId, STEPS);
  if (hasVideo(d)) await recordStep(d.runId, "Downloading", { status: "done" });
  if (d.concept) {
    await recordStep(d.runId, "Watching", { status: "done" });
    await set(id, { status: "analysing", error: null });
    await score(id);
    return;
  }
  await set(id, { status: hasVideo(d) ? "analysing" : "queued", error: null });
  await enqueue(hasVideo(d) ? "analyse-inspiration" : "ingest-inspiration", { inspirationId: id }, d.runId);
}

/** Run again: watch the reel afresh and score it again, whatever it said before (after a prompt or profile change, or a
 *  bad watch). Downloads it again if it never arrived. Any plan you already made from it stays. */
export async function rerun(id: string): Promise<void> {
  const d = await load(id);
  if (["queued", "downloading", "analysing"].includes(d.status)) throw new HttpError(409, "It's already running");
  await resetRun(d.runId, STEPS);
  await set(id, { analysis: null, concept: null, viability: null, overridden: false, error: null, status: hasVideo(d) ? "analysing" : "queued" });
  if (hasVideo(d)) await recordStep(d.runId, "Downloading", { status: d.immichAssetId && !d.videoFile ? "skipped" : "done" });
  await enqueue(hasVideo(d) ? "analyse-inspiration" : "ingest-inspiration", { inspirationId: id }, d.runId);
}

/** Instagram wouldn't give the reel to the worker: pick the video from Immich (save it to your phone first) and watch that. */
export async function attachFile(id: string, assetId: string): Promise<void> {
  const d = await load(id);
  if (hasVideo(d)) throw new HttpError(409, "This one already has its video");
  await requireVideo(assetId);
  await set(id, { immichAssetId: assetId, status: "analysing", error: null });
  await resetRun(d.runId, STEPS);
  await recordStep(d.runId, "Downloading", { status: "skipped", summary: "Picked from Immich" });
  await enqueue("analyse-inspiration", { inspirationId: id }, d.runId);
}

/** Make (or Make anyway on a Skip). */
export async function make(id: string): Promise<string> {
  const d = await load(id);
  if (!d.viability || !d.concept) throw new HttpError(409, "Wait for the verdict first");
  await set(id, { status: "scored", ...(d.status === "skipped" ? { overridden: true } : {}) });
  return createPlan("inspiration", id);
}

// ---------- Reads ----------

function toView(d: InspirationRow, steps: InspirationView["steps"]): InspirationView {
  return {
    id: d.id,
    url: d.url,
    source: d.source,
    note: d.note,
    status: d.status,
    title: d.concept?.title ?? d.meta?.caption.slice(0, 80) ?? (d.url || "Reel from Immich"),
    creator: d.meta?.creator || null,
    steps,
    viability: d.viability ?? null,
    concept: d.concept ?? null,
    hasVideo: hasVideo(d),
    overridden: d.overridden,
    planId: d.planId ?? null,
    error: d.error ?? null,
    createdAt: d.createdAt.toISOString(),
  };
}

export async function listInspirations(): Promise<InspirationView[]> {
  const docs = await db().select().from(inspirations).orderBy(desc(inspirations.createdAt)).limit(50);
  const runs = await getRuns(docs.map((d) => d.runId));
  return docs.map((d) => toView(d, (runs.get(d.runId) ?? []).map((s) => ({ name: s.name, status: s.status, summary: s.summary ?? null }))));
}
