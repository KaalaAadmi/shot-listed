// ShotListed's tables in your shared PostgreSQL (docs/DATABASE_SCHEMA.md). Photos and videos live in Immich;
// these tables hold everything ShotListed adds on top. Nested data (steps, captions, shots, chats) is jsonb:
// it is always read and written whole, never queried inside.
// After changing this file: `npm run db:generate` writes the next migration into drizzle/.
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { CaptionSet, ReelDescription } from "./captions/engine.ts";
import type { Draft, FeedbackTurn } from "./captions/feedback.ts";
import type { Concept, InspirationAnalysis, Viability } from "./inspiration-rules.ts";
import type { ChatTurn, Numbers, PlanShot, Version } from "./plan-rules.ts";
import type { InspirationMeta, JobType, RunStep, SelectedCaption, SettingsData, StepName, StepState } from "./types.ts";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow();

/** One row, id "app". Every field is optional; unset means the default. */
export const settings = pgTable("settings", {
  id: text("id").primaryKey(),
  data: jsonb("data").$type<SettingsData>().notNull().default({}),
  updatedAt: updatedAt(),
});

/** Immich assets you told ShotListed never to use in plans. Everything else about an asset is Immich's. */
export const libraryFlags = pgTable("library_flags", {
  assetId: text("asset_id").primaryKey(),
  excluded: boolean("excluded").notNull().default(true),
  updatedAt: updatedAt(),
});

export const finals = pgTable(
  "finals",
  {
    id: uuid("id").primaryKey(),
    /** The Immich asset of your exported reel; null if you unlinked it. */
    assetId: text("asset_id"),
    planId: uuid("plan_id"),
    title: text("title").notNull(),
    titleIsDefault: boolean("title_is_default").notNull().default(true),
    notes: text("notes").notNull().default(""),
    steps: jsonb("steps").$type<Record<StepName, StepState>>().notNull(),
    description: jsonb("description").$type<ReelDescription>(),
    descriptionEdited: boolean("description_edited").notNull().default(false),
    descriptionPrompt: text("description_prompt"),
    captions: jsonb("captions").$type<CaptionSet>(),
    captionsPrompt: text("captions_prompt"),
    selected: jsonb("selected").$type<SelectedCaption>(),
    draft: jsonb("draft").$type<Draft>(),
    feedback: jsonb("feedback").$type<FeedbackTurn[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("finals_asset_id").on(t.assetId), index("finals_created_at").on(t.createdAt)],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey(),
    type: text("type").$type<JobType>().notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull(),
    attempts: integer("attempts").notNull().default(0),
    leaseUntil: at("lease_until"),
    runId: uuid("run_id"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // The worker's claim reads the oldest queued job.
  (t) => [index("jobs_queued").on(t.createdAt).where(sql`${t.status} = 'queued'`), index("jobs_status").on(t.status, t.updatedAt)],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey(),
    kind: text("kind").$type<"inspiration" | "idea" | "plan" | "final">().notNull(),
    subjectId: uuid("subject_id").notNull(),
    steps: jsonb("steps").$type<RunStep[]>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: at("finished_at"),
  },
  (t) => [index("runs_finished_at").on(t.finishedAt)],
);

export const inspirations = pgTable(
  "inspirations",
  {
    id: uuid("id").primaryKey(),
    url: text("url").notNull().default(""),
    shortcode: text("shortcode"),
    source: text("source").$type<"share" | "sync" | "upload">().notNull(),
    note: text("note").notNull().default(""),
    status: text("status").$type<"queued" | "downloading" | "analysing" | "scored" | "planned" | "skipped" | "failed">().notNull(),
    /** A reel you picked from Immich because Instagram wouldn't give it to the worker. */
    immichAssetId: text("immich_asset_id"),
    /** The downloaded reel, relative to the worker's DATA_DIR. */
    videoFile: text("video_file"),
    meta: jsonb("meta").$type<InspirationMeta>(),
    analysis: jsonb("analysis").$type<InspirationAnalysis>(),
    concept: jsonb("concept").$type<Concept>(),
    analysisPrompt: text("analysis_prompt"),
    viability: jsonb("viability").$type<Viability>(),
    viabilityPrompt: text("viability_prompt"),
    overridden: boolean("overridden").notNull().default(false),
    planId: uuid("plan_id"),
    runId: uuid("run_id").notNull(),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("inspirations_shortcode").on(t.shortcode), index("inspirations_created_at").on(t.createdAt)],
);

export const ideas = pgTable(
  "ideas",
  {
    id: uuid("id").primaryKey(),
    title: text("title").notNull(),
    status: text("status").$type<"chatting" | "briefed" | "planned" | "dropped">().notNull(),
    messages: jsonb("messages").$type<{ at: string; role: "you" | "model"; text: string }[]>().notNull().default([]),
    summary: text("summary"),
    folded: integer("folded").notNull().default(0),
    readiness: text("readiness").$type<"exploring" | "almost" | "ready">(),
    brief: jsonb("brief").$type<Concept>(),
    briefSource: text("brief_source").$type<"chat" | "pasted">(),
    assumptions: jsonb("assumptions").$type<string[]>(),
    questions: jsonb("questions").$type<string[]>(),
    viability: jsonb("viability").$type<Viability>(),
    prompts: jsonb("prompts").$type<Record<string, string>>().notNull().default({}),
    planId: uuid("plan_id"),
    kan: jsonb("kan").$type<KanLink>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("ideas_updated_at").on(t.status, t.updatedAt)],
);

export type ClipPack = { status: "none" | "building" | "ready" | "failed"; albumId?: string };

/**
 * The plan's or idea's card on the Kan board, and what both sides looked like at the last sync, so a
 * change can be told apart from the other side's (lib/kan-sync.ts). `removed`: the card was deleted or
 * archived in Kan; no new card is made until the item changes status in ShotListed.
 */
export type KanLink = {
  cardId?: string;
  removed?: boolean;
  last?: {
    list?: string;
    title?: string;
    dueDate?: string | null;
    notes?: string;
    descHash?: string;
    checklistId?: string;
    structure?: string;
    /** shot id → [checklist item id, ticked] */
    items?: Record<string, [string, boolean]>;
  };
};
export type PlanAudio = { inspiration: { title: string; url: string }; searchTerms: string[]; vibe: string; useInspirationSound: boolean; note: string };

export const plans = pgTable(
  "plans",
  {
    id: uuid("id").primaryKey(),
    sourceKind: text("source_kind").$type<"inspiration" | "idea">().notNull(),
    sourceId: uuid("source_id").notNull(),
    concept: jsonb("concept").$type<Concept>().notNull(),
    title: text("title").notNull(),
    format: text("format").notNull(),
    status: text("status").$type<"planned" | "filming" | "editing" | "ready" | "posted" | "skipped">().notNull(),
    build: text("build").$type<"building" | "ready" | "failed">().notNull(),
    error: text("error"),
    shootDay: boolean("shoot_day").notNull().default(false),
    hooks: jsonb("hooks").$type<{ text: string; style: string }[]>().notNull().default([]),
    shots: jsonb("shots").$type<PlanShot[]>().notNull(),
    audio: jsonb("audio").$type<PlanAudio>().notNull(),
    editNotes: jsonb("edit_notes").$type<string[]>().notNull().default([]),
    clipPack: jsonb("clip_pack").$type<ClipPack>().notNull().default({ status: "none" }),
    finalId: uuid("final_id"),
    postedAt: at("posted_at"),
    postedNumbers: jsonb("posted_numbers").$type<Numbers>(),
    /** Your own notes; also the "Notes" part of the Kan card. */
    notes: text("notes").notNull().default(""),
    /** When you want it posted; the Kan card's due date. */
    dueDate: at("due_date"),
    kan: jsonb("kan").$type<KanLink>(),
    runId: uuid("run_id").notNull(),
    version: integer("version").notNull().default(1),
    history: jsonb("history").$type<Version[]>().notNull().default([]),
    chat: jsonb("chat").$type<ChatTurn[]>().notNull().default([]),
    summary: text("summary"),
    folded: integer("folded").notNull().default(0),
    prompts: jsonb("prompts").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("plans_source").on(t.sourceKind, t.sourceId),
    index("plans_updated_at").on(t.updatedAt),
    index("plans_posted_at").on(t.postedAt),
  ],
);

export type StockResult = { pexelsId: number; url: string; credit: string; duration: number; width: number; height: number };

/** Small bits of state that belong to no row, e.g. the Kan board's list and label IDs and the last sync's outcome. */
export const syncState = pgTable("sync_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull(),
  updatedAt: updatedAt(),
});

/** Pexels searches, kept 30 days. */
export const stock = pgTable("stock", {
  id: text("id").primaryKey(),
  results: jsonb("results").$type<StockResult[]>().notNull(),
  fetchedAt: at("fetched_at").notNull().defaultNow(),
});

export type FinalRow = typeof finals.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
export type RunRow = typeof runs.$inferSelect;
export type InspirationRow = typeof inspirations.$inferSelect;
export type IdeaRow = typeof ideas.$inferSelect;
export type PlanRow = typeof plans.$inferSelect;
