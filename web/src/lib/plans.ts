import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { HttpError } from "./auth.ts";
import { background as after } from "./background.ts";
import { kickKanSync } from "./kan-kick.ts";
import { foldChat, threadText } from "./chat.ts";
import { appendJson, db, schema, type Patch } from "./db.ts";
import { gradeBeat } from "./grading.ts";
import { findAsset, immichKind, immichLink } from "./immich.ts";
import { assetView } from "./immich-rules.ts";
import { conceptText } from "./inspiration-rules.ts";
import { enqueue } from "./jobs.ts";
import { captionVoice, getSettings, requireVideo, updateSettings } from "./library.ts";
import { captionWriter } from "./models.ts";
import { searchStock } from "./pexels.ts";
import {
  addTake,
  applyOperations,
  applyTakeResult,
  applyWriting,
  cardText,
  failTake as failTakeShot,
  overrideTake as overrideTakeShot,
  chatSchema,
  formatsText,
  appendHistory,
  historyDraftSchema,
  numbersText,
  type HistoryDraft,
  type Numbers,
  type PlanStatus,
  commit,
  isShootDay,
  isStockAppropriate,
  placeAll,
  placeStock,
  takeResultSchema,
  shotDone,
  shotsFromConcept,
  shotsText,
  stockQuery,
  toFilmIt,
  undo as undoVersion,
  withClips,
  writerSchema,
  type Alternate,
  type ChatTurn,
  type Graded,
  type PlanDoc,
  type PlanShot,
  type PlanView,
} from "./plan-rules.ts";
import { promptStamp, renderPrompt } from "./prompts.ts";
import { getRuns, recordStep, resetRun, startRun } from "./runs.ts";

// A plan is built in the web app's background (`after()`): matching 5–10 beats against the library is a
// handful of model calls. The web app is a long-running container on the K8 Plus, so there is no time limit.

const { plans } = schema;
type PlanPatch = Patch<typeof plans>;

export const STEPS = ["Matching clips", "Stock footage", "Writing"] as const;
type Step = (typeof STEPS)[number];
const SHORT: Record<string, Step> = { matching: STEPS[0], stock: STEPS[1], writing: STEPS[2] };
export type From = keyof typeof SHORT;

async function load(id: string): Promise<PlanDoc> {
  const [plan] = await db().select().from(plans).where(eq(plans.id, id));
  if (!plan) throw new HttpError(404, "Not found");
  return plan;
}

const set = async (id: string, patch: PlanPatch) => {
  await db().update(plans).set({ ...patch, updatedAt: new Date() }).where(eq(plans.id, id));
  kickKanSync();
};

// ---------- Where a plan's concept comes from ----------

async function sourceOf(kind: PlanDoc["sourceKind"], id: string) {
  if (kind === "idea") {
    const [i] = await db().select({ brief: schema.ideas.brief }).from(schema.ideas).where(eq(schema.ideas.id, id));
    if (!i?.brief) throw new HttpError(409, "Make the brief first");
    return { concept: i.brief, audioTitle: "", url: "", own: true };
  }
  const [d] = await db().select().from(schema.inspirations).where(eq(schema.inspirations.id, id));
  if (!d?.concept) throw new HttpError(409, "That reel hasn't been watched yet");
  return { concept: d.concept, audioTitle: d.meta?.audio.title ?? "", url: d.url, own: false };
}

/** Starts a plan for an inspiration or an idea and builds it in the background. */
export async function createPlan(kind: PlanDoc["sourceKind"], sourceId: string): Promise<string> {
  const [existing] = await db().select({ id: plans.id }).from(plans).where(and(eq(plans.sourceKind, kind), eq(plans.sourceId, sourceId)));
  if (existing) return existing.id;
  const src = await sourceOf(kind, sourceId);
  const id = randomUUID();
  const now = new Date();
  const shots = shotsFromConcept(src.concept);
  const plan: typeof plans.$inferInsert = {
    id,
    sourceKind: kind,
    sourceId,
    concept: src.concept,
    title: src.concept.title,
    format: src.concept.format,
    status: "planned",
    build: "building",
    shootDay: isShootDay(shots),
    hooks: [],
    shots,
    audio: { inspiration: { title: src.audioTitle, url: src.url }, searchTerms: src.concept.audio.searchTerms, vibe: src.concept.audio.idea, useInspirationSound: false, note: "" },
    editNotes: [],
    clipPack: { status: "none" },
    runId: await startRun("plan", id, [...STEPS]),
    version: 1,
    history: [],
    chat: [],
    createdAt: now,
    updatedAt: now,
  };
  await db().insert(plans).values(plan);
  kickKanSync();
  after(() => buildPlan(id, "matching"));
  return id;
}

/** Re-runs from a step to the end (a failed build, or the pipeline view's "Retry from here"). */
export async function rerun(id: string, from: From): Promise<void> {
  const plan = await load(id);
  if (plan.build === "building") throw new HttpError(409, "Already working on this one");
  await set(id, { build: "building", error: null });
  await resetRun(plan.runId, [...STEPS]);
  for (const name of STEPS.slice(0, STEPS.indexOf(SHORT[from]))) await recordStep(plan.runId, name, { status: "done" });
  after(() => buildPlan(id, from));
}

// ---------- Writing ----------

async function write(plan: Pick<PlanDoc, "concept" | "sourceKind" | "audio">, shots: PlanShot[]) {
  const voice = captionVoice(await getSettings());
  const p = renderPrompt("plan-writer", {
    creatorProfile: voice.creatorProfile,
    contentHistory: voice.contentHistory,
    source: plan.sourceKind === "inspiration" ? "Based on someone else's reel" : "My own idea",
    concept: conceptText(plan.concept),
    shots: shotsText(shots),
    audio: `Idea: ${plan.concept.audio.idea}${plan.audio.inspiration.title && plan.audio.inspiration.title !== "unknown" ? `\nOriginal sound: ${plan.audio.inspiration.title}` : ""}`,
  });
  const raw = await captionWriter().generateJson({ system: p.system, parts: [{ text: p.user }], schema: p.schema, temperature: p.temperature });
  return writerSchema.parse(raw);
}

/** Film it cards that have no directions yet (added in the chat). Quietly skips if the plan moved on meanwhile. */
async function fillDirections(id: string): Promise<void> {
  try {
    const plan = await load(id);
    if (!plan.shots.some((s) => s.source === "film_it" && (s.filmIt?.recordSeconds ?? 0) === 0)) return;
    const shots = applyWriting(plan.shots, await write(plan, plan.shots), true);
    await db().update(plans).set({ shots, updatedAt: new Date() }).where(and(eq(plans.id, id), eq(plans.version, plan.version)));
  } catch (err) {
    console.error(`Directions for plan ${id} failed:`, err);
  }
}

// ---------- Building ----------

/** Never throws: a failure is written to the plan and its run, and the screen offers Retry. */
export async function buildPlan(id: string, from: From): Promise<void> {
  let step: Step = SHORT[from];
  try {
    const plan = await load(id);
    const first = !Object.keys(plan.prompts).length;
    let shots = from === "matching" ? shotsFromConcept(plan.concept) : plan.shots;
    const prompts: Record<string, string> = { ...plan.prompts };

    if (from === "matching") {
      await recordStep(plan.runId, step, { status: "running" });
      const beats = plan.concept.beats;
      const graded = await Promise.all(
        shots.map((s, i) => gradeBeat(plan.concept, s.beat, s.seconds, `Shot ${i + 1} of ${shots.length}`).catch((err: unknown) => {
          console.error(`Grading shot ${i + 1} failed:`, err);
          return { alternates: [] as Alternate[], best: -1 };
        })),
      );
      shots = placeAll(shots, graded);
      // Keep the reel's own on-screen text per beat as a starting point; the writer replaces it.
      shots = shots.map((s, i) => ({ ...s, onScreenText: beats[i]?.onScreenText ?? "" }));
      prompts.grader = promptStamp("clip-grader");
      const placed = shots.filter((s) => s.source === "library").length;
      await recordStep(plan.runId, step, { status: "done", summary: `${placed} of ${shots.length} from your library` });
      step = STEPS[1];
    }

    if (step === STEPS[1]) {
      await recordStep(plan.runId, step, { status: "running" });
      let stocked = 0;
      shots = await Promise.all(
        shots.map(async (s) => {
          if (s.source !== "film_it" || !isStockAppropriate(s.beat)) return s;
          try {
            const hit = (await searchStock(stockQuery(s.beat))).find((r) => r.duration >= s.seconds);
            if (!hit) return s;
            stocked++;
            return placeStock(s, { pexelsId: hit.pexelsId, url: hit.url, credit: hit.credit });
          } catch (err) {
            console.error("Stock search failed:", err);
            return s;
          }
        }),
      );
      await recordStep(plan.runId, step, { status: "done", summary: stocked ? `${stocked} stock clip${stocked === 1 ? "" : "s"}` : "None needed" });
      step = STEPS[2];
    }

    await recordStep(plan.runId, step, { status: "running" });
    const w = await write(plan, shots);
    shots = applyWriting(shots, w);
    prompts.writer = promptStamp("plan-writer");
    const filmIt = shots.filter((s) => s.source === "film_it").length;
    await recordStep(plan.runId, step, { status: "done", summary: filmIt ? `${filmIt} to film` : "All shots covered" });

    const patch = first ? { shots, shootDay: isShootDay(shots) } : commit(plan, shots, `Re-ran ${from}`);
    await set(id, {
      ...patch,
      hooks: w.hooks.slice(0, 3),
      audio: { ...plan.audio, searchTerms: w.audio.searchTerms.length ? w.audio.searchTerms : plan.audio.searchTerms, vibe: w.audio.vibe, useInspirationSound: w.audio.useInspirationSound, note: w.audio.note },
      editNotes: w.editNotes.slice(0, 4),
      build: "ready",
      prompts,
      error: null,
    });
    const mark = { status: "planned" as const, planId: id, updatedAt: new Date() };
    if (plan.sourceKind === "inspiration") await db().update(schema.inspirations).set(mark).where(eq(schema.inspirations.id, plan.sourceId));
    else await db().update(schema.ideas).set(mark).where(eq(schema.ideas.id, plan.sourceId));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Plan ${id} failed at ${step}:`, err);
    const plan = await load(id).catch(() => null);
    await set(id, { build: "failed", error: message.slice(0, 300) }).catch(() => undefined);
    if (plan) await recordStep(plan.runId, step, { status: "failed", error: message }).catch(() => undefined);
  }
}

// ---------- Reading ----------

export async function getPlan(id: string): Promise<PlanView> {
  const plan = await load(id);
  const ids = [...new Set(plan.shots.flatMap((s) => [s.libraryItemId, ...s.alternates.map((a) => a.libraryItemId), ...s.takes.map((t) => t.libraryItemId)]).filter((x): x is string => !!x))];
  // Kinds come from Immich; one that was deleted there shows as a blank tile.
  const assets = await Promise.all(ids.map((x) => findAsset(x).catch(() => null)));
  const { history, createdAt, postedAt, updatedAt, dueDate, kan, ...rest } = plan;
  void updatedAt;
  const steps = (await getRuns([plan.runId])).get(plan.runId) ?? [];
  return {
    ...rest,
    packUrl: plan.clipPack.albumId ? immichLink(`/albums/${plan.clipPack.albumId}`) : null,
    postedAt: postedAt?.toISOString() ?? null,
    dueDate: dueDate?.toISOString() ?? null,
    onKan: !!kan?.cardId,
    canUndo: history.length > 0,
    steps: steps.map((s) => ({ name: s.name, status: s.status, summary: s.summary ?? null, error: s.error ?? null })),
    clips: Object.fromEntries(
      ids.map((x, i) => {
        const a = assets[i];
        return [x, a ? { url: assetView(a, false).url, kind: immichKind(a), thumb: true } : { url: null, kind: "video" as const, thumb: false }];
      }),
    ),
    createdAt: createdAt.toISOString(),
  };
}

// ---------- Editing: swap, chat, undo ----------

async function save(plan: PlanDoc, patch: PlanPatch, turns: ChatTurn[] = []): Promise<void> {
  // The version guard stops two edits from overwriting each other.
  const res = await db()
    .update(plans)
    .set({ ...patch, ...(turns.length ? { chat: appendJson(plans.chat, turns) } : {}), updatedAt: new Date() })
    .where(and(eq(plans.id, plan.id), eq(plans.version, plan.version)))
    .returning({ id: plans.id });
  if (!res.length) throw new HttpError(409, "The plan changed while you were doing that. Try again.");
  kickKanSync();
}

/** Tap an alternate (1-based, as in the chat) to use it: the same as use_alternate. */
export async function swapAlternate(id: string, shotId: string, alternate: number): Promise<void> {
  const plan = await load(id);
  const shot = plan.shots.find((s) => s.id === shotId);
  if (!shot) throw new HttpError(404, "No such shot");
  const edit = applyOperations(plan.shots, [{ op: "use_alternate", shot: shot.n, toPosition: 0, seconds: 0, text: "", alternate, description: "" }]);
  if (!edit.ok) throw new HttpError(409, edit.error);
  await save(plan, commit(plan, edit.shots, `Used another clip for shot ${shot.n}`));
}

export async function undo(id: string): Promise<void> {
  const plan = await load(id);
  const back = undoVersion(plan);
  if (!back) throw new HttpError(409, "Nothing to undo");
  await set(id, back);
}

export async function sendMessage(id: string, text: string): Promise<void> {
  const plan = await load(id);
  if (plan.build !== "ready") throw new HttpError(409, "The plan isn't ready yet");
  if (plan.shots.some((s) => s.searching)) throw new HttpError(409, "Still looking for clips. One moment.");
  const voice = captionVoice(await getSettings());
  const p = renderPrompt("plan-chat", {
    creatorProfile: voice.creatorProfile,
    concept: conceptText(plan.concept),
    plan: `Version ${plan.version}\n${shotsText(plan.shots)}`,
    thread: threadText(plan.chat, plan.folded, plan.summary ?? undefined),
    message: text,
  });
  const out = chatSchema.parse(await captionWriter().generateJson({ system: p.system, parts: [{ text: p.user }], schema: p.schema, temperature: p.temperature }));

  const now = new Date();
  let reply = out.reply;
  let patch: PlanPatch = {};
  let finds: { shotId: string; description: string }[] = [];
  let applied = false;
  if (out.operations.length) {
    const edit = applyOperations(plan.shots, out.operations);
    if (!edit.ok) reply = `${out.reply} ${edit.error} I haven't changed anything.`;
    else {
      const searching = new Set(edit.finds.map((f) => f.shot));
      const shots = edit.shots.map((s) => (searching.has(s.n) ? { ...s, searching: true } : s));
      patch = commit(plan, shots, text.slice(0, 80), now);
      finds = edit.finds.map((f) => ({ shotId: shots[f.shot - 1].id, description: f.description }));
      applied = true;
    }
  }
  const turns: ChatTurn[] = [
    { at: now.toISOString(), role: "you", text },
    { at: now.toISOString(), role: "model", text: reply, ...(applied ? { operations: out.operations, version: plan.version + 1 } : {}) },
  ];
  await save(plan, { ...patch, prompts: { ...plan.prompts, chat: p.prompt } }, turns);

  if (finds.length) after(() => runFinds(id, finds));
  else if (applied) after(() => fillDirections(id));
  after(async () => {
    const fresh = await load(id).catch(() => null);
    if (!fresh) return;
    const folded = await foldChat("plan chat", fresh.chat, fresh.folded, fresh.summary ?? undefined).catch(() => null);
    if (folded) await db().update(plans).set(folded).where(eq(plans.id, id));
  });
}

/** `find_clip`: search and grade again for each shot, then say what happened in the chat. */
async function runFinds(id: string, finds: { shotId: string; description: string }[]): Promise<void> {
  const notes: string[] = [];
  for (const f of finds) {
    let message: string;
    let graded: Graded = { alternates: [], best: -1 };
    try {
      const plan = await load(id);
      const shot = plan.shots.find((s) => s.id === f.shotId);
      if (!shot) continue;
      graded = await gradeBeat(plan.concept, f.description, shot.seconds, `Shot ${shot.n} of ${plan.shots.length}`);
      // The clip that was there stays on offer as an alternate.
      const prior = shot.source === "library" ? toFilmIt({ ...shot, alternates: [] }).alternates : [];
      const found = graded.alternates.filter((a) => !prior.some((p) => p.libraryItemId === a.libraryItemId));
      const pick = graded.best >= 0 ? found.findIndex((a) => a.libraryItemId === graded.alternates[graded.best].libraryItemId) : -1;
      const updated = { ...withClips({ ...shot, alternates: [...prior, ...shot.alternates.filter((a) => !found.some((x) => x.libraryItemId === a.libraryItemId))] }, found, pick), searching: undefined };
      message = pick >= 0 ? `Found a clip for shot ${shot.n} (${found[pick].fit}): ${found[pick].label}.` : `Nothing in your library fits shot ${shot.n}, so it's now a Film it card.`;
      const shots = plan.shots.map((s) => (s.id === shot.id ? updated : s));
      // ponytail: if you edited the plan while this ran, the version guard drops the result; ask again.
      await save(plan, commit(plan, shots, `Looked for a clip for shot ${shot.n}`));
    } catch (err) {
      console.error(`Finding a clip for plan ${id} failed:`, err);
      message = "I couldn't search just now. Try again in a moment.";
    }
    notes.push(message);
  }
  // Any searching flag still up (a failed search, or a guard that dropped the result) is cleared,
  // and the outcome goes into the chat. One locked read-modify-write so a parallel edit isn't lost.
  await db().transaction(async (tx) => {
    const [plan] = await tx.select({ shots: plans.shots }).from(plans).where(eq(plans.id, id)).for("update");
    if (!plan) return;
    const shots = plan.shots.map(({ searching, ...s }) => (void searching, s));
    const turn: ChatTurn = { at: new Date().toISOString(), role: "model", text: notes.join(" ") };
    await tx
      .update(plans)
      .set({ shots, ...(notes.length ? { chat: appendJson(plans.chat, [turn]) } : {}) })
      .where(eq(plans.id, id));
  });
  await fillDirections(id);
}

export type PlanSummary = { id: string; title: string; format: string; status: PlanDoc["status"]; build: PlanDoc["build"]; shootDay: boolean; shots: number; filmIt: number; postedAt: string | null; dueDate: string | null; updatedAt: string };

export async function listPlans(): Promise<PlanSummary[]> {
  const docs = await db()
    .select({ id: plans.id, title: plans.title, format: plans.format, status: plans.status, build: plans.build, shootDay: plans.shootDay, shots: plans.shots, postedAt: plans.postedAt, dueDate: plans.dueDate, updatedAt: plans.updatedAt })
    .from(plans)
    .orderBy(desc(plans.updatedAt))
    .limit(100);
  return docs.map((p) => ({
    id: p.id,
    title: p.title,
    format: p.format,
    status: p.status,
    build: p.build,
    shootDay: p.shootDay,
    shots: p.shots.length,
    filmIt: p.shots.filter((s) => !shotDone(s)).length,
    postedAt: p.postedAt?.toISOString() ?? null,
    dueDate: p.dueDate?.toISOString() ?? null,
    updatedAt: p.updatedAt.toISOString(),
  }));
}

/** The last ten posted reels' formats, for freshness checks (viability judge, idea coach). */
export async function recentFormats(): Promise<string> {
  const posted = await db()
    .select({ format: plans.format, title: plans.title, postedAt: plans.postedAt })
    .from(plans)
    .where(isNotNull(plans.postedAt))
    .orderBy(desc(plans.postedAt))
    .limit(10);
  return formatsText(posted.map((p) => ({ format: p.format, title: p.title, postedAt: p.postedAt! })));
}

// ---------- Takes and the clip pack (phase 9) ----------

/** Changes one shot without a new version, but bumps `version` so a chat edit that read the old plan can't overwrite it. */
async function patchShot(id: string, shotId: string, fn: (s: PlanShot) => PlanShot | null, extra: PlanPatch = {}): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const plan = await load(id);
    const shot = plan.shots.find((s) => s.id === shotId);
    if (!shot) throw new HttpError(404, "No such shot");
    const next = fn(shot);
    if (!next) throw new HttpError(404, "No such take");
    const res = await db()
      .update(plans)
      .set({ shots: plan.shots.map((s) => (s.id === shotId ? next : s)), ...extra, version: sql`${plans.version} + 1`, updatedAt: new Date() })
      .where(and(eq(plans.id, id), eq(plans.version, plan.version)))
      .returning({ id: plans.id });
    if (res.length) {
      kickKanSync();
      return;
    }
  }
  throw new HttpError(409, "The plan changed while you were doing that. Try again.");
}

/** You picked a take from Immich for a Film it card: the worker checks it. */
export async function attachTake(id: string, shotId: string, assetId: string): Promise<void> {
  const plan = await load(id);
  await requireVideo(assetId);
  await patchShot(id, shotId, (s) => addTake(s, assetId), plan.status === "planned" ? { status: "filming" } : {});
  await enqueue("check-take", { planId: id, shotId, assetId });
}

/** Use anyway. */
export async function overrideTake(id: string, shotId: string, assetId: string): Promise<void> {
  await patchShot(id, shotId, (s) => overrideTakeShot(s, assetId));
}

/** For the worker's `check-take` job. */
export async function takeContext(id: string, shotId: string) {
  const plan = await load(id);
  const shot = plan.shots.find((s) => s.id === shotId);
  if (!shot) throw new HttpError(404, "No such shot");
  return { card: cardText(shot), seconds: shot.seconds, requiredSeconds: Math.min(shot.seconds, shot.filmIt?.recordSeconds || shot.seconds) };
}

/** The worker's verdict on a take. A take that was replaced meanwhile is ignored. */
export async function recordTake(id: string, raw: unknown): Promise<void> {
  const r = takeResultSchema.parse(raw);
  await patchShot(id, r.shotId, (s) => (s.takes.some((t) => t.libraryItemId === r.assetId) ? applyTakeResult(s, r) : s));
}

export async function markTakeFailed(id: string, shotId: string, assetId: string, error: string): Promise<void> {
  await patchShot(id, shotId, (s) => failTakeShot(s, assetId, error)).catch(() => undefined);
}

const HANDLE_S = 0.5;

/** Everything the worker needs to cut the pack: library shots with half-second handles, and what is missing. */
export async function packManifest(id: string) {
  const plan = await load(id);
  const ids = plan.shots.flatMap((s) => (s.source === "library" && s.libraryItemId ? [s.libraryItemId] : []));
  const found = await Promise.all(ids.map((x) => findAsset(x)));
  const kinds = new Map(found.flatMap((a) => (a ? [[a.id, immichKind(a)] as const] : [])));
  const clips = plan.shots
    .filter((s) => s.source === "library" && s.libraryItemId)
    .map((s) => ({ n: s.n, name: s.n === 1 ? "hook" : "shot", kind: kinds.get(s.libraryItemId!) ?? "video", assetId: s.libraryItemId!, from: Math.max(0, (s.in ?? 0) - HANDLE_S), to: (s.out ?? 0) > 0 ? (s.out ?? 0) + HANDLE_S : 0 }));
  const missing = plan.shots
    .filter((s) => s.source !== "library")
    .map((s) => `${String(s.n).padStart(2, "0")}: ${s.source === "stock" ? `stock clip, download from ${s.stock?.url}` : "film this one"} (${s.beat})`);
  return { title: plan.title, clips, missing };
}

export async function requestPack(id: string): Promise<void> {
  const plan = await load(id);
  if (plan.build !== "ready") throw new HttpError(409, "The plan isn't ready yet");
  if (plan.clipPack.status === "building") throw new HttpError(409, "Already making the clip pack");
  await set(id, { clipPack: { status: "building" } });
  await enqueue("clip-pack", { planId: id });
}

/** The pack is an album in Immich: open it on your phone and save the clips into your editor. */
export async function packDone(id: string, albumId: string): Promise<void> {
  await set(id, { clipPack: { status: "ready", albumId } });
}

export async function packFailed(id: string): Promise<void> {
  await set(id, { clipPack: { status: "failed" } });
}

export type ShootCard = { planId: string; planTitle: string; shotId: string; n: number; seconds: number; shot: string; framing: string; recordSeconds: number; takes: number; reshoot: string | null };

/** Open Film it cards across plans, grouped by where they are filmed (cards with no directions yet are left out). */
export async function shootList(): Promise<{ where: string; cards: ShootCard[] }[]> {
  const docs = await db()
    .select({ id: plans.id, title: plans.title, shots: plans.shots })
    .from(plans)
    .where(and(inArray(plans.status, ["planned", "filming"]), eq(plans.build, "ready")))
    .orderBy(desc(plans.updatedAt));
  const groups = new Map<string, { where: string; cards: ShootCard[] }>();
  for (const p of docs) {
    for (const s of p.shots) {
      const f = s.filmIt;
      if (s.source !== "film_it" || s.doneByHand || !f || f.recordSeconds <= 0) continue;
      const where = f.where.trim() || "Anywhere";
      const g = groups.get(where.toLowerCase()) ?? { where, cards: [] };
      const last = s.takes.at(-1);
      g.cards.push({ planId: p.id, planTitle: p.title, shotId: s.id, n: s.n, seconds: s.seconds, shot: f.shot || s.beat, framing: f.framing, recordSeconds: f.recordSeconds, takes: f.takes, reshoot: last?.verdict === "reshoot" ? (last.fix ?? "Reshoot") : null });
      groups.set(where.toLowerCase(), g);
    }
  }
  return [...groups.values()].sort((a, b) => b.cards.length - a.cards.length);
}

// ---------- The board and posting (phase 10) ----------

/** Moves a plan between board columns. Posted stamps the date (for format freshness); leaving it clears the date. */
export async function setStatus(id: string, status: PlanStatus): Promise<void> {
  const plan = await load(id);
  await set(id, { status, postedAt: status === "posted" ? (plan.postedAt ?? new Date()) : null });
}

/** Title, notes and post-by date: yours to change here or on the Kan card. */
export async function updateDetails(id: string, patch: { title?: string; notes?: string; dueDate?: string | null }): Promise<void> {
  await load(id);
  await set(id, {
    ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 200) } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes.slice(0, 5000) } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate ? new Date(patch.dueDate) : null } : {}),
  });
}

/** You filmed a Film it shot outside ShotListed (or untick it). The same tick as on the Kan card. */
export async function markFilmed(id: string, shotId: string, done: boolean): Promise<void> {
  await patchShot(id, shotId, (s) => (s.source === "film_it" ? { ...s, doneByHand: done } : s));
}

/** Links a final cut to its plan (both ways) and moves the plan on to Ready to post if it was earlier. */
export async function linkFinal(id: string, finalId: string): Promise<void> {
  const plan = await load(id);
  const linked = await db().update(schema.finals).set({ planId: id }).where(eq(schema.finals.id, finalId)).returning({ id: schema.finals.id });
  if (!linked.length) throw new HttpError(404, "No such final cut");
  const early: PlanStatus[] = ["planned", "filming", "editing"];
  await set(id, { finalId, ...(early.includes(plan.status) ? { status: "ready" } : {}) });
}

/** Marks the plan Posted and keeps the numbers you typed. */
export async function markPosted(id: string, numbers: Numbers): Promise<void> {
  await setStatus(id, "posted");
  await set(id, { postedNumbers: numbers });
}

/** The content-history writer's entry for a posted reel. You edit it, then tap Add to history. */
export async function draftHistory(id: string): Promise<HistoryDraft & { prompt: string }> {
  const plan = await load(id);
  if (plan.status !== "posted") throw new HttpError(409, "Mark it Posted first");
  const [final] = plan.finalId ? await db().select({ selected: schema.finals.selected }).from(schema.finals).where(eq(schema.finals.id, plan.finalId)) : [];
  const caption = final?.selected ? [final.selected.text, final.selected.hashtags.join(" ")].join("\n").trim() : "(not recorded)";
  const p = renderPrompt("content-history-writer", {
    contentHistory: captionVoice(await getSettings()).contentHistory,
    reel: [`Title: ${plan.title}`, `Posted: ${plan.postedAt?.toISOString().slice(0, 10)}`, `Format: ${plan.concept.format}`, `Hook: ${plan.concept.hook}`, `Caption used: ${caption}`].join("\n"),
    numbers: numbersText(plan.postedNumbers ?? {}),
  });
  const raw = await captionWriter().generateJson({ system: p.system, parts: [{ text: p.user }], schema: p.schema, temperature: p.temperature });
  return { ...historyDraftSchema.parse(raw), prompt: p.prompt };
}

/** Appends your (edited) entry to Settings → Content history. Only runs when you tap. */
export async function addToHistory(entry: string): Promise<void> {
  await updateSettings({ captionContentHistory: appendHistory(captionVoice(await getSettings()).contentHistory, entry) });
}
