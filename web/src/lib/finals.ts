import "server-only";
import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { after } from "next/server";
import { HttpError } from "./auth.ts";
import { cleanHashtags } from "./captions/instagram-format.ts";
import { describeForPrompt, descriptionSchema, writeCaptions, type CaptionContext, type CaptionSet, type ReelDescription } from "./captions/engine.ts";
import { askFeedback, type Draft } from "./captions/feedback.ts";
import { db, schema, type Patch } from "./db.ts";
import { enqueue } from "./jobs.ts";
import { captionVoice, getSettings, requireVideo } from "./library.ts";
import { captionWriter } from "./models.ts";
import { planDirection } from "./plan-rules.ts";
import { promptStamp } from "./prompts.ts";
import type { FinalRow } from "./schema.ts";
import type { FinalView, SelectedCaption, StepName, StepState } from "./types.ts";

// The Captions screen. Your exported reel is an Immich video. The worker watches it (frames and a
// Whisper transcript, then the vision model: job `describe-final`), you check the description, and
// the writer model writes the captions here in the web app.

const { finals } = schema;

/** A step still "running" after this long was cut off (a worker restart, a lost job). */
const STALE_RUN_MS = 20 * 60 * 1000;
const STEP_ORDER: StepName[] = ["watch", "describe", "review", "captions"];
const FEEDBACK_TURNS = 30;

/**
 * Rounds written before the v3.0 prompt had one shared hashtag list and no feedback.
 * Fill in the gaps so the screen can show them the same way.
 */
function normaliseCaptions(c: CaptionSet | null | undefined): CaptionSet | null {
  if (!c) return null;
  const legacy = c as CaptionSet & { hashtags?: string[] };
  return {
    ...c,
    options: c.options.map((o) => ({ ...o, hashtags: o.hashtags ?? legacy.hashtags ?? [] })),
    keywordsWoven: c.keywordsWoven ?? [],
    feedback: c.feedback ?? { rating: "", mostSimilarReel: "", lesson: "", improvement: "" },
    trial: c.trial ?? { recommended: false, reason: "" },
    writtenBy: c.writtenBy ?? "Gemini",
  };
}

function normaliseSelected(doc: FinalRow, captions: CaptionSet | null): SelectedCaption | null {
  if (!doc.selected) return null;
  const option = captions?.options.find((o) => o.id === doc.selected!.captionId);
  return { ...doc.selected, hashtags: doc.selected.hashtags ?? option?.hashtags ?? [] };
}

const waiting = (): StepState => ({ status: "waiting" });
const now = () => new Date().toISOString();

function isStale(step: StepState): boolean {
  return step.status === "running" && !!step.startedAt && Date.now() - Date.parse(step.startedAt) > STALE_RUN_MS;
}

function isBusy(doc: FinalRow): boolean {
  return STEP_ORDER.some((s) => doc.steps[s].status === "running" && !isStale(doc.steps[s]));
}

// ---------- Reads ----------

function toView(doc: FinalRow): FinalView {
  const captions = normaliseCaptions(doc.captions);
  const steps = Object.fromEntries(
    STEP_ORDER.map((name) => {
      const s = doc.steps[name];
      const stale = isStale(s);
      const seconds = s.startedAt && s.finishedAt ? Math.round((Date.parse(s.finishedAt) - Date.parse(s.startedAt)) / 1000) : null;
      return [name, { status: stale ? "failed" : s.status, error: stale ? "Timed out. Retry to pick up from here." : (s.error ?? null), seconds }];
    }),
  ) as FinalView["steps"];

  return {
    id: doc.id,
    title: doc.title,
    notes: doc.notes,
    video: doc.assetId
      ? { assetId: doc.assetId, url: `/api/media/assets/${doc.assetId}/video`, poster: `/api/media/assets/${doc.assetId}/preview` }
      : null,
    steps,
    busy: isBusy(doc),
    description: doc.description ?? null,
    captions,
    selected: normaliseSelected(doc, captions),
    draft: doc.draft ?? null,
    feedback: doc.feedback ?? [],
    createdAt: doc.createdAt.toISOString(),
  };
}

async function load(id: string): Promise<FinalRow> {
  const [doc] = await db().select().from(finals).where(eq(finals.id, id));
  if (!doc) throw new HttpError(404, "Not found");
  return doc;
}

export async function getFinal(id: string): Promise<FinalView> {
  return toView(await load(id));
}

export async function listFinals(): Promise<FinalView[]> {
  const docs = await db().select().from(finals).orderBy(desc(finals.createdAt)).limit(50);
  return docs.map(toView);
}

// ---------- Create and run ----------

/** A video you picked in Immich (or uploaded through ShotListed into Immich). */
export async function createFinal(assetId: string, notes: string): Promise<{ id: string; existing: boolean }> {
  const asset = await requireVideo(assetId);

  // Picking the same export twice reopens the existing captions instead of paying again.
  const [existing] = await db().select({ id: finals.id }).from(finals).where(eq(finals.assetId, assetId));
  if (existing) return { id: existing.id, existing: true };

  const id = randomUUID();
  await db()
    .insert(finals)
    .values({
      id,
      assetId,
      title: asset.originalFileName.replace(/\.[^.]+$/, ""),
      titleIsDefault: true,
      notes: notes.trim(),
      steps: { watch: waiting(), describe: waiting(), review: waiting(), captions: waiting() },
    })
    .onConflictDoNothing();
  return { id, existing: false };
}

async function setStep(id: string, step: StepName, state: StepState, extra: Patch<typeof finals> = {}) {
  await db().transaction(async (tx) => {
    const [doc] = await tx.select({ steps: finals.steps }).from(finals).where(eq(finals.id, id)).for("update");
    if (!doc) return;
    await tx.update(finals).set({ steps: { ...doc.steps, [step]: state }, ...extra, updatedAt: new Date() }).where(eq(finals.id, id));
  });
}

/**
 * Marks the steps from `from` onwards as waiting and refuses to start a second run
 * while one is going. Returns the first step to run; the caller runs it in `after()`.
 * `description` is your corrected version from the review step.
 */
export async function prepareRun(id: string, from?: StepName, description?: ReelDescription): Promise<StepName> {
  const doc = await load(id);
  if (isBusy(doc)) throw new HttpError(409, "Already working on this one");

  // Default: resume at the first step that isn't finished. Review isn't run, it's answered.
  const finished = (s: StepName) => doc.steps[s].status === "done" || doc.steps[s].status === "skipped";
  let start = from ?? STEP_ORDER.find((s) => !finished(s)) ?? "captions";
  if (start === "review") start = "captions";
  if (start === "describe") start = "watch"; // one worker job does both; frames are cheap to pull again
  if (start === "captions" && !doc.description) start = "watch";
  if (start === "watch" && !doc.assetId) {
    throw new HttpError(409, "The video was unlinked, so it can't be watched again. Captions can still be regenerated.");
  }

  const reset = STEP_ORDER.slice(STEP_ORDER.indexOf(start));
  const steps = { ...doc.steps, ...Object.fromEntries(reset.map((s) => [s, waiting()])) };
  // Going on from the review step closes it; a description fixed there is kept.
  if (start === "captions" && doc.steps.review.status === "needs_you") steps.review = { status: "done", finishedAt: now() };
  // Mark the first step running now, so a double tap can't start two runs.
  steps[start] = { status: "running", startedAt: now() };
  await db()
    .update(finals)
    .set({ steps, ...(description && start === "captions" ? { description, descriptionEdited: true } : {}), updatedAt: new Date() })
    .where(eq(finals.id, id));
  return start;
}

/** Runs from `start` to the end. Watching is the worker's job; captions run here. Never throws. */
export async function runFrom(id: string, start: StepName, direction?: string): Promise<void> {
  if (start === "watch" || start === "describe") {
    try {
      await enqueue("describe-final", { finalId: id });
    } catch (err) {
      await failStep(id, "watch", err);
    }
    return;
  }
  await writeRound(id, direction);
}

async function failStep(id: string, step: StepName, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Final ${id} failed at ${step}:`, err);
  const doc = await load(id).catch(() => null);
  await setStep(id, step, { status: "failed", startedAt: doc?.steps[step].startedAt, finishedAt: now(), error: message.slice(0, 300) }).catch(() => undefined);
}

/** The captions step. Never throws: a failure is written to the step. */
async function writeRound(id: string, direction?: string): Promise<void> {
  try {
    const doc = await load(id);
    const startedAt = now();
    await setStep(id, "captions", { status: "running", startedAt });
    if (!doc.description) throw new Error("No description to write captions from");
    const voice = captionVoice(await getSettings());
    const [plan] = doc.planId ? await db().select().from(schema.plans).where(eq(schema.plans.id, doc.planId)) : [];
    const ctx: CaptionContext = {
      systemPrompt: voice.systemPrompt,
      contentHistory: voice.contentHistory,
      notes: doc.notes,
      direction: [plan && planDirection(plan), direction].filter(Boolean).join("\n\n") || undefined,
    };
    const captions = await writeCaptions(captionWriter(), doc.description, ctx);
    const recommended = captions.options.find((o) => o.recommended) ?? captions.options[0];
    // A new round replaces your selection with the new recommendation.
    const selected: SelectedCaption = { captionId: recommended.id, text: recommended.text, hashtags: recommended.hashtags };
    await setStep(id, "captions", { status: "done", startedAt, finishedAt: now() }, { captions, selected, captionsPrompt: promptStamp("write-captions") });
  } catch (err) {
    await failStep(id, "captions", err);
  }
}

// ---------- What the worker reports ----------

/** For the worker's `describe-final` job. */
export async function forHost(id: string) {
  const doc = await load(id);
  if (!doc.assetId) throw new HttpError(404, "The video was unlinked");
  return { assetId: doc.assetId, notes: doc.notes, title: doc.title };
}

/** The worker moved on to a step (watch: frames and transcript; describe: the vision model). */
export async function recordHostStep(id: string, step: "watch" | "describe", status: "running" | "done" | "failed", error?: string): Promise<void> {
  const doc = await load(id);
  const prev = doc.steps[step];
  const state: StepState =
    status === "running"
      ? { status, startedAt: now() }
      : { status, startedAt: prev.startedAt ?? now(), finishedAt: now(), ...(error ? { error: error.slice(0, 300) } : {}) };
  await setStep(id, step, state);
}

/** The worker's description. Saved, then either paused for your check or straight on to captions. */
export async function recordDescription(id: string, raw: unknown, prompt: string): Promise<void> {
  const doc = await load(id);
  const description = descriptionSchema.parse(raw);
  const steps = { ...doc.steps, describe: { status: "done" as const, startedAt: doc.steps.describe.startedAt ?? now(), finishedAt: now() } };
  // Pause here so you can fix what the model misread, unless you turned that off.
  const pause = (await getSettings()).checkDescriptionFirst !== false;
  steps.review = pause ? { status: "needs_you" } : { status: "skipped" };
  await db()
    .update(finals)
    .set({
      steps,
      description,
      descriptionEdited: false,
      descriptionPrompt: prompt,
      // Keep your own title if you renamed it; otherwise the model's beats the file name.
      ...(doc.titleIsDefault && description.title.trim() ? { title: description.title.trim() } : {}),
      updatedAt: new Date(),
    })
    .where(eq(finals.id, id));
  if (!pause) after(() => writeRound(id));
}

/** The `describe-final` job gave up: the step that was running fails and the screen offers Retry. */
export async function markDescribeFailed(id: string, error: string): Promise<void> {
  const doc = await load(id).catch(() => null);
  if (!doc) return;
  const step: StepName = doc.steps.describe.status === "running" ? "describe" : "watch";
  await failStep(id, step, new Error(error));
}

// ---------- Edits ----------

export async function updateFinal(id: string, patch: { title?: string; notes?: string; selected?: SelectedCaption; draft?: Draft }): Promise<FinalView> {
  const doc = await load(id);
  // "draft" is your own caption built from the options.
  if (patch.selected && patch.selected.captionId !== "draft" && !doc.captions?.options.some((o) => o.id === patch.selected!.captionId)) {
    throw new HttpError(400, "Unknown caption option");
  }
  if (patch.draft) patch = { ...patch, draft: { ...patch.draft, hashtags: cleanHashtags(patch.draft.hashtags, 30) } };
  if (patch.selected) {
    // Clean and dedupe, but don't silently drop extras: the editor warns when there are more than 5.
    patch = { ...patch, selected: { ...patch.selected, hashtags: cleanHashtags(patch.selected.hashtags, 30) } };
  }
  await db()
    .update(finals)
    .set({ ...patch, ...(patch.title !== undefined ? { titleIsDefault: false } : {}), updatedAt: new Date() })
    .where(eq(finals.id, id));
  return getFinal(id);
}

/** Starts a fresh feedback thread. */
export async function clearFeedback(id: string): Promise<FinalView> {
  await load(id);
  await db().update(finals).set({ feedback: [], updatedAt: new Date() }).where(eq(finals.id, id));
  return getFinal(id);
}

/** One feedback call on your draft. Needs captions to exist; the thread is kept on the final cut. */
export async function giveFeedback(id: string, draft: Draft, question: string): Promise<FinalView> {
  const doc = await load(id);
  const captions = normaliseCaptions(doc.captions);
  if (!captions || !doc.description) throw new HttpError(409, "Write the captions first");
  const voice = captionVoice(await getSettings());
  const reply = await askFeedback(captionWriter(), {
    systemPrompt: voice.systemPrompt,
    contentHistory: voice.contentHistory,
    description: describeForPrompt(doc.description, doc.notes),
    options: captions.options,
    draft,
    question,
    thread: doc.feedback ?? [],
  });
  const turn = { question, draft, reply, prompt: promptStamp("caption-feedback") };
  await db()
    .update(finals)
    .set({ feedback: [...(doc.feedback ?? []), turn].slice(-FEEDBACK_TURNS), draft, updatedAt: new Date() })
    .where(eq(finals.id, id));
  return getFinal(id);
}

/** Forgets the captions here. The video stays in Immich. */
export async function deleteFinal(id: string): Promise<void> {
  const doc = await load(id);
  if (isBusy(doc)) throw new HttpError(409, "Wait until it finishes");
  await db().update(schema.plans).set({ finalId: null }).where(eq(schema.plans.finalId, id));
  await db().delete(finals).where(eq(finals.id, id));
}
