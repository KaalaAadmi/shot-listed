import type { CaptionSet, ReelDescription } from "./captions/engine.ts";
import type { Draft, FeedbackTurn } from "./captions/feedback.ts";
import type { HashtagPlacement } from "./captions/instagram-format.ts";
import type { Concept, Viability } from "./inspiration-rules.ts";

// Shapes shared by the server and the browser. What is stored is described in lib/schema.ts.

/** Settings → stored as one jsonb row. Every field optional; unset means the default. */
export type SettingsData = {
  /** Your Social Media Manager prompt. Unset means the v3.0 default in captions/default-voice.ts. */
  captionSystemPrompt?: string;
  /** Your Content History Reference. Unset means the default. */
  captionContentHistory?: string;
  hashtagPlacement?: HashtagPlacement;
  /** Off by default: your structure puts hashtags on line 5, right under the question. */
  blankLineBeforeHashtags?: boolean;
  /** Pause after the description so you can correct it. On unless set to false. */
  checkDescriptionFirst?: boolean;
  /** Who you are and what works, for the planner and idea coach. Unset means the default. */
  creatorProfile?: string;
};

export type Settings = SettingsData & { updatedAt: Date };

// ---------- Final cuts (Captions screen) ----------

/** The option you picked, with your edits. Hashtags are kept apart so they can go in the first comment. */
export type SelectedCaption = { captionId: string; text: string; hashtags: string[] };

/** watch: the worker pulls frames and a transcript; describe: the vision model writes them up. */
export type StepName = "watch" | "describe" | "review" | "captions";
/** `needs_you`: paused for your input. `skipped`: turned off in Settings. */
export type StepStatus = "waiting" | "running" | "done" | "failed" | "needs_you" | "skipped";
/** Times are ISO strings (they live in jsonb). */
export type StepState = { status: StepStatus; startedAt?: string; finishedAt?: string; error?: string };

export type FinalView = {
  id: string;
  title: string;
  notes: string;
  /** The reel in Immich: a poster frame and a streaming link through ShotListed. */
  video: { assetId: string; url: string; poster: string } | null;
  steps: Record<StepName, { status: StepStatus; error: string | null; seconds: number | null }>;
  busy: boolean;
  description: ReelDescription | null;
  captions: CaptionSet | null;
  selected: SelectedCaption | null;
  draft: Draft | null;
  feedback: FeedbackTurn[];
  createdAt: string;
};

// ---------- The library (Immich) ----------

/** An Immich photo or video as the browser sees it. Thumbnails and video go through ShotListed's /api/media routes. */
export type AssetView = {
  id: string;
  kind: "photo" | "video";
  filename: string;
  contentType: string;
  takenAt: string | null;
  durationS: number | null;
  width: number | null;
  height: number | null;
  /** /api/media/assets/{id}/thumbnail */
  url: string;
  /** Always true: Immich has made a thumbnail for everything it shows. */
  thumb: true;
  /** Never offered in plans. */
  excluded: boolean;
};

// ---------- Jobs for the worker ----------

export type JobType = "describe-final" | "ingest-inspiration" | "analyse-inspiration" | "clip-pack" | "check-take";

// ---------- Shared reels ----------

export type InspirationStatus = "queued" | "downloading" | "analysing" | "scored" | "planned" | "skipped" | "failed";

/** What yt-dlp found; counts are null when Instagram didn't say. */
export type InspirationMeta = {
  creator: string;
  caption: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  durationS: number | null;
  audio: { title: string; isOriginal: boolean | null };
};

export type RunStepStatus = "waiting" | "running" | "done" | "needs_you" | "skipped" | "failed";
/** Times are ISO strings (they live in jsonb). */
export type RunStep = { name: string; status: RunStepStatus; startedAt?: string; finishedAt?: string; summary?: string; error?: string };

/** What the Inbox shows. */
export type InspirationView = {
  id: string;
  url: string;
  source: "share" | "sync" | "upload";
  note: string;
  status: InspirationStatus;
  title: string;
  creator: string | null;
  steps: { name: string; status: RunStepStatus; summary: string | null }[];
  viability: Viability | null;
  concept: Concept | null;
  hasVideo: boolean;
  overridden: boolean;
  planId: string | null;
  error: string | null;
  createdAt: string;
};
