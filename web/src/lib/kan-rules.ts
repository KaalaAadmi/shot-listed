// What a plan or idea looks like on the Kan board, and how a change on either side wins. Pure: no
// server imports, so tests cover it. lib/kan-sync.ts does the calls.
import { createHash } from "node:crypto";
import type { PlanDoc, PlanShot, PlanStatus } from "./plan-rules.ts";
import { shotDone } from "./plan-rules.ts";

export type ListKey = "ideas" | PlanStatus;

/** The board's lists, in order. Matched by the IDs saved at setup, else by name, else created. */
export const KAN_LISTS: { key: ListKey; name: string }[] = [
  { key: "ideas", name: "Ideas" },
  { key: "planned", name: "Planned" },
  { key: "filming", name: "Filming" },
  { key: "editing", name: "Editing" },
  { key: "ready", name: "Ready to post" },
  { key: "posted", name: "Posted" },
  { key: "skipped", name: "Skipped" },
];

export type LabelKey = "shootDay" | "needsFilming" | "packReady" | "building" | "failed";

/** Labels ShotListed sets and clears. Labels you add yourself in Kan are left alone. */
export const KAN_LABELS: Record<LabelKey, { name: string; colour: string }> = {
  shootDay: { name: "Shoot day", colour: "#f59e0b" },
  needsFilming: { name: "Needs filming", colour: "#ef4444" },
  packReady: { name: "Clip pack ready", colour: "#10b981" },
  building: { name: "Building", colour: "#6366f1" },
  failed: { name: "Build failed", colour: "#dc2626" },
};

export const NOTES_MARKER = "Notes: write below this line (it syncs with ShotListed)";
export const SHOTS_CHECKLIST = "Shots";

export const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Notes as compared and stored: trimmed lines, at most one blank line in a row. */
export function normaliseNotes(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

/** Kan stores descriptions as HTML from its editor; this turns one back into plain lines. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/(p|li|h[1-6]|div|blockquote|pre|tr)>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e] ?? (e.startsWith("#") ? String.fromCharCode(Number(e.slice(1))) : m));
}

const notesHtml = (notes: string) =>
  normaliseNotes(notes)
    .split("\n")
    .map((l) => (l ? `<p>${esc(l)}</p>` : "<p></p>"))
    .join("");

/** Everything you wrote under the Notes line in Kan. Empty when the line is gone. */
export function extractNotes(html: string | null | undefined): string {
  const text = htmlToText(html ?? "");
  const at = text.indexOf(NOTES_MARKER);
  return at < 0 ? "" : normaliseNotes(text.slice(at + NOTES_MARKER.length));
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LINK = new RegExp(`(?:/(plans|ideas)/|shotlisted:(plan|idea):)(${UUID})`, "i");

/** The plan or idea a card belongs to, from the link ShotListed put in its description. */
export function linkOf(html: string | null | undefined): { kind: "plan" | "idea"; id: string } | null {
  const m = (html ?? "").match(LINK);
  if (!m) return null;
  const kind = (m[1] ?? m[2]).toLowerCase().startsWith("plan") ? "plan" : "idea";
  return { kind, id: m[3].toLowerCase() };
}

function linkHtml(kind: "plan" | "idea", id: string, appUrl?: string): string {
  const path = `/${kind === "plan" ? "plans" : "ideas"}/${id}`;
  return appUrl ? `<a href="${esc(appUrl.replace(/\/$/, "") + path)}">Open in ShotListed</a>` : `<code>shotlisted:${kind}:${id}</code>`;
}

type PlanForCard = Pick<PlanDoc, "id" | "format" | "hooks" | "audio" | "editNotes" | "clipPack" | "postedAt" | "postedNumbers" | "status" | "build" | "error">;

/** The card's description: ShotListed's summary, then your notes under the Notes line. */
export function planDescription(p: PlanForCard, notes: string, links: { appUrl?: string; albumUrl?: string | null }): string {
  const parts = [`<p>${linkHtml("plan", p.id, links.appUrl)} · ${esc(p.format)}</p>`];
  if (p.build === "failed") parts.push(`<p><strong>Build failed:</strong> ${esc(p.error ?? "open it in ShotListed and re-run")}</p>`);
  if (p.hooks?.length) parts.push(`<p><strong>Hooks</strong></p><ul>${p.hooks.map((h) => `<li>${esc(h.text)}</li>`).join("")}</ul>`);
  const terms = p.audio?.searchTerms ?? [];
  const audio = [p.audio?.vibe, terms.length ? `search: ${terms.join(", ")}` : ""].filter(Boolean).join(" · ");
  if (audio) parts.push(`<p><strong>Audio:</strong> ${esc(audio)}</p>`);
  if (p.editNotes?.length) parts.push(`<p><strong>Edit notes</strong></p><ul>${p.editNotes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`);
  if (p.clipPack.status === "ready" && links.albumUrl) parts.push(`<p><strong>Clip pack:</strong> <a href="${esc(links.albumUrl)}">open the album in Immich</a></p>`);
  if (p.postedAt) {
    const n = p.postedNumbers ?? {};
    const nums = Object.entries(n)
      .filter(([, v]) => typeof v === "number")
      .map(([k, v]) => `${k} ${(v as number).toLocaleString("en")}`)
      .join(" · ");
    parts.push(`<p><strong>Posted</strong> ${p.postedAt.toISOString().slice(0, 10)}${nums ? ` · ${esc(nums)}` : ""}</p>`);
  }
  parts.push(`<hr><p><strong>${NOTES_MARKER}</strong></p>${notesHtml(notes)}`);
  return parts.join("");
}

export function ideaDescription(i: { id: string; status: string; brief: { hook: string; format: string } | null }, appUrl?: string): string {
  const state = i.brief ? `Brief ready: move this card to Planned to make the plan.` : `Still an idea: chat it through or write the brief in ShotListed, then move it to Planned.`;
  return [
    `<p>${linkHtml("idea", i.id, appUrl)}</p>`,
    i.brief ? `<p><strong>${esc(i.brief.format)}</strong> · ${esc(i.brief.hook)}</p>` : "",
    `<p>${esc(state)}</p>`,
  ].join("");
}

/** Labels the plan should carry right now. */
export function desiredLabels(p: Pick<PlanDoc, "status" | "shootDay" | "shots" | "clipPack" | "build">): LabelKey[] {
  const early = p.status === "planned" || p.status === "filming";
  const out: LabelKey[] = [];
  if (early && p.shootDay) out.push("shootDay");
  if (early && p.shots.some((s) => !shotDone(s))) out.push("needsFilming");
  if (p.clipPack.status === "ready") out.push("packReady");
  if (p.build === "building") out.push("building");
  if (p.build === "failed") out.push("failed");
  return out;
}

const KIND = { library: "library clip", stock: "stock", film_it: "film it" } as const;

export const shotItemTitle = (s: Pick<PlanShot, "n" | "beat" | "seconds" | "source">) =>
  `${s.n}. ${s.beat.replace(/\s+/g, " ").trim().slice(0, 400)} · ${s.seconds} s · ${KIND[s.source]}`;

/** Changes when shots are added, removed, reordered or re-described: then the checklist is rebuilt. */
export const structureOf = (shots: Pick<PlanShot, "id" | "n" | "beat" | "seconds" | "source">[]) => hash(shots.map((s) => `${s.id}=${shotItemTitle(s)}`).join("\n"));

/**
 * Three-way merge of one field. `last` is what both sides agreed on at the last sync.
 * "push": ShotListed's value goes to Kan (also on the first sync, and when both changed: ShotListed wins).
 * "pull": only Kan changed, so its value comes into ShotListed.
 */
export function threeWay<T>(last: T | undefined, local: T, remote: T, eq: (a: T, b: T) => boolean = Object.is): "same" | "push" | "pull" {
  if (eq(local, remote)) return "same";
  if (last === undefined || !eq(local, last)) return "push";
  return "pull";
}

/** Due dates compared by instant, whatever the string form. */
export const sameDate = (a: string | null | undefined, b: string | null | undefined) =>
  (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);

export const isoOrNull = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
