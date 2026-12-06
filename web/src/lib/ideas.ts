import "server-only";
import { randomUUID } from "node:crypto";
import { desc, eq, ne, sql } from "drizzle-orm";
import { HttpError } from "./auth.ts";
import { background as after } from "./background.ts";
import { kickKanSync } from "./kan-kick.ts";
import { foldChat, threadText } from "./chat.ts";
import { appendJson, db, schema, type Patch } from "./db.ts";
import { briefSchema, briefWarnings, checkBrief, coachSchema, firstTitle } from "./idea-rules.ts";
import { conceptSchema, type Concept } from "./inspiration-rules.ts";
import { judge } from "./inspirations.ts";
import { captionVoice, getSettings } from "./library.ts";
import { captionWriter } from "./models.ts";
import { createPlan, recentFormats } from "./plans.ts";
import { renderPrompt } from "./prompts.ts";
import type { IdeaRow } from "./schema.ts";

const { ideas } = schema;
type IdeaDoc = IdeaRow;

const set = async (id: string, patch: Patch<typeof ideas>) => {
  await db().update(ideas).set({ ...patch, updatedAt: new Date() }).where(eq(ideas.id, id));
  kickKanSync();
};

/** Sets one key in the prompts jsonb without touching the others. */
const promptKey = (key: string, value: string) => sql`${ideas.prompts} || ${JSON.stringify({ [key]: value })}::jsonb`;

// Your own ideas: a chat with a coach (idea-coach), a brief made from it or pasted (brief-maker), a viability
// score for information only, then the same plan as for a shared reel.

async function load(id: string): Promise<IdeaDoc> {
  const [idea] = await db().select().from(ideas).where(eq(ideas.id, id));
  if (!idea) throw new HttpError(404, "Not found");
  return idea;
}

export type IdeaView = Omit<IdeaDoc, "createdAt" | "updatedAt"> & { warnings: string[]; updatedAt: string };

function view(idea: IdeaDoc): IdeaView {
  const { createdAt, updatedAt, ...rest } = idea;
  void createdAt;
  return { ...rest, warnings: rest.brief ? briefWarnings(rest.brief) : [], updatedAt: updatedAt.toISOString() };
}

export async function getIdea(id: string): Promise<IdeaView> {
  return view(await load(id));
}

export type IdeaSummary = { id: string; title: string; status: IdeaDoc["status"]; planId: string | null; updatedAt: string };

export async function listIdeas(): Promise<IdeaSummary[]> {
  const docs = await db()
    .select({ id: ideas.id, title: ideas.title, status: ideas.status, planId: ideas.planId, updatedAt: ideas.updatedAt })
    .from(ideas)
    .where(ne(ideas.status, "dropped"))
    .orderBy(desc(ideas.updatedAt))
    .limit(100);
  return docs.map((d) => ({ id: d.id, title: d.title, status: d.status, planId: d.planId ?? null, updatedAt: d.updatedAt.toISOString() }));
}

/** A new idea from your first message; the coach answers it. */
export async function createIdea(text: string): Promise<string> {
  const id = randomUUID();
  const now = new Date();
  await db().insert(ideas).values({ id, title: firstTitle(text), status: "chatting", messages: [], createdAt: now, updatedAt: now });
  kickKanSync();
  await sendMessage(id, text);
  return id;
}

export async function sendMessage(id: string, text: string): Promise<void> {
  const idea = await load(id);
  if (idea.status === "planned") throw new HttpError(409, "This idea already has a plan");
  const voice = captionVoice(await getSettings());
  const p = renderPrompt("idea-coach", {
    creatorProfile: voice.creatorProfile,
    contentHistory: voice.contentHistory,
    recentFormats: await recentFormats(),
    thread: threadText(idea.messages, idea.folded, idea.summary ?? undefined),
    message: text,
  });
  const out = coachSchema.parse(await captionWriter().generateJson({ system: p.system, parts: [{ text: p.user }], schema: p.schema, temperature: p.temperature }));
  const at = new Date().toISOString();
  await set(id, {
    readiness: out.readiness,
    // The brief names the idea once there is one; until then the coach's working title does.
    ...(out.workingTitle.trim() && !idea.brief ? { title: out.workingTitle.trim().slice(0, 80) } : {}),
    prompts: promptKey("coach", p.prompt),
    messages: appendJson(ideas.messages, [{ at, role: "you", text }, { at, role: "model", text: out.reply }]),
  });
  after(async () => {
    const fresh = await load(id).catch(() => null);
    const folded = fresh && (await foldChat("idea chat", fresh.messages, fresh.folded, fresh.summary ?? undefined).catch(() => null));
    if (folded) await db().update(ideas).set(folded).where(eq(ideas.id, id));
  });
}

// ---------- The brief ----------

async function brief(mode: "chat" | "pasted", material: string) {
  const p = renderPrompt("brief-maker", { mode, material });
  const out = briefSchema.parse(await captionWriter().generateJson({ system: p.system, parts: [{ text: p.user }], schema: p.schema, temperature: p.temperature }));
  return { concept: checkBrief(out.concept), assumptions: out.assumptions, questions: out.questions, prompt: p.prompt };
}

/** Viability is for information and never blocks; a failure just leaves it out. */
async function score(id: string, concept: Concept): Promise<void> {
  try {
    const { viability, prompt } = await judge(concept, "own");
    await db().update(ideas).set({ viability, prompts: promptKey("viability", prompt) }).where(eq(ideas.id, id));
  } catch (err) {
    console.error(`Scoring idea ${id} failed:`, err);
  }
}

async function saveBrief(id: string, b: Awaited<ReturnType<typeof brief>>, source: "chat" | "pasted"): Promise<void> {
  await set(id, {
    brief: b.concept,
    briefSource: source,
    assumptions: b.assumptions,
    questions: b.questions,
    status: "briefed",
    title: b.concept.title.slice(0, 80),
    prompts: promptKey("brief", b.prompt),
    viability: null,
  });
  after(() => score(id, b.concept));
}

/** Make the brief from the chat. */
export async function makeBrief(id: string): Promise<void> {
  const idea = await load(id);
  if (idea.status === "planned") throw new HttpError(409, "This idea already has a plan");
  if (!idea.messages.length) throw new HttpError(409, "Talk the idea through first");
  await saveBrief(id, await brief("chat", threadText(idea.messages, idea.folded, idea.summary ?? undefined)), "chat");
}

/** Paste a brief from anywhere: a new idea that starts at the brief. */
export async function pasteBrief(text: string): Promise<string> {
  const b = await brief("pasted", text);
  const id = randomUUID();
  const now = new Date();
  await db().insert(ideas).values({ id, title: b.concept.title.slice(0, 80), status: "chatting", messages: [], createdAt: now, updatedAt: now });
  kickKanSync();
  await saveBrief(id, b, "pasted");
  return id;
}

/** Your edits to the brief. `questions` is the list that remains after you answered or dismissed some. */
export async function editBrief(id: string, raw: unknown, questions: string[]): Promise<void> {
  const idea = await load(id);
  if (idea.status === "planned") throw new HttpError(409, "This idea already has a plan");
  const concept = checkBrief(conceptSchema.parse(raw));
  await set(id, { brief: concept, questions: questions.filter((q) => idea.questions?.includes(q)), title: concept.title.slice(0, 80), status: "briefed", viability: null });
  after(() => score(id, concept));
}

export async function makePlan(id: string): Promise<string> {
  const idea = await load(id);
  if (!idea.brief) throw new HttpError(409, "Make the brief first");
  if (idea.questions?.length) throw new HttpError(409, "Answer or dismiss the questions on the brief first");
  if (briefWarnings(idea.brief).some((w) => w.startsWith("Add shots"))) throw new HttpError(409, "Add shots to the brief first");
  return createPlan("idea", id);
}

export async function dropIdea(id: string): Promise<void> {
  await load(id);
  await set(id, { status: "dropped" });
}
