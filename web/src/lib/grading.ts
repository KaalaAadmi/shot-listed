import "server-only";
import { durationSeconds, immichKind, previewImage, type ImmichAsset } from "./immich.ts";
import { sizeOf } from "./immich-rules.ts";
import type { Concept } from "./inspiration-rules.ts";
import { nearest } from "./library.ts";
import { visionModel } from "./models.ts";
import { checkGrades, type Candidate, type Graded } from "./plan-rules.ts";
import { renderPrompt } from "./prompts.ts";

// Finding library clips for a beat: Immich's smart search proposes, the clip grader looks and decides
// (prompts/clip-grader.md). Plans place what it grades exact or works; the viability judge counts them.

const CANDIDATES = 5;

const header = (c: Pick<Concept, "title" | "format" | "hook">) => `Title: ${c.title}\nFormat: ${c.format}\nHook: ${c.hook}`;

function describe(a: ImmichAsset, i: number): string {
  const { width, height } = sizeOf(a);
  const shape = width && height ? (width === height ? "square" : width > height ? "horizontal" : "vertical") : "unknown shape";
  const d = durationSeconds(a.duration);
  const taken = (a.localDateTime ?? a.fileCreatedAt ?? "").slice(0, 10);
  return `Candidate ${i + 1} · ${immichKind(a)}${d ? ` · ${d.toFixed(1)} s` : ""} · ${shape}${taken ? ` · taken ${taken}` : ""} · file ${a.originalFileName}`;
}

/** The five closest library items for a description, graded by looking at their previews. */
// ponytail: videos are graded on Immich's one preview frame, not the three frames clip-grader.md describes; add frames if grades miss.
export async function gradeBeat(concept: Pick<Concept, "title" | "format" | "hook">, beat: string, seconds: number, label: string): Promise<Graded> {
  const assets = await nearest(beat, CANDIDATES);
  if (!assets.length) return { alternates: [], best: -1 };
  const images = await Promise.all(assets.map((a) => previewImage(a.id)));
  const candidates: Candidate[] = assets.map((a) => ({ id: a.id, label: a.originalFileName, kind: immichKind(a), durationS: durationSeconds(a.duration) ?? 0 }));
  const p = renderPrompt("clip-grader", { concept: header(concept), beat: `${label} · ${seconds} s · shows: ${beat}`, candidates: assets.map(describe).join("\n") });
  const raw = await visionModel().generateJson({
    system: p.system,
    parts: [{ text: p.user }, ...images.flatMap((image, i) => [{ text: `Candidate ${i + 1}:` }, { image }])],
    schema: p.schema,
    temperature: p.temperature,
  });
  return checkGrades(raw, candidates, seconds);
}

/**
 * For each beat, how many library clips the grader would place (exact or works), capped at 5. Feeds the
 * viability score's clip coverage. One vision call per beat; a beat whose grading fails counts as none.
 */
export async function likelyClips(concept: Concept): Promise<number[]> {
  return Promise.all(
    concept.beats.map((b, i) =>
      gradeBeat(concept, b.shows, b.seconds, `Shot ${i + 1} of ${concept.beats.length}`)
        .then((g) => g.alternates.filter((a) => a.fit !== "weak").length)
        .catch((err: unknown) => {
          console.error(`Coverage for beat ${i + 1} failed:`, err);
          return 0;
        }),
    ),
  );
}
