import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  desiredLabels,
  extractNotes,
  htmlToText,
  linkOf,
  normaliseNotes,
  NOTES_MARKER,
  planDescription,
  sameDate,
  shotItemTitle,
  structureOf,
  threeWay,
} from "../src/lib/kan-rules.ts";
import type { PlanShot } from "../src/lib/plan-rules.ts";

const ID = "3f6c2a1e-1b2c-4d3e-8f4a-5b6c7d8e9f01";
const shot = (o: Partial<PlanShot> = {}): PlanShot => ({ id: "s1", n: 1, seconds: 3, beat: "Me at the gym mirror", onScreenText: "", textPosition: "none", source: "film_it", alternates: [], takes: [], status: "open", ...o });
const plan = {
  id: ID,
  format: "POV skit",
  hooks: [{ text: "Nobody warned me <about> this", style: "text" }],
  audio: { inspiration: { title: "", url: "" }, searchTerms: ["lofi"], vibe: "dry", useInspirationSound: false, note: "" },
  editNotes: ["Cut on the beat"],
  clipPack: { status: "ready" as const, albumId: "a" },
  postedAt: new Date("2026-12-01T10:00:00Z"),
  postedNumbers: { views: 3120 },
  status: "posted" as const,
  build: "ready" as const,
  error: null,
};

describe("threeWay", () => {
  test("only Kan changed: pull", () => assert.equal(threeWay("a", "a", "b"), "pull"));
  test("only ShotListed changed: push", () => assert.equal(threeWay("a", "b", "a"), "push"));
  test("both changed: ShotListed wins", () => assert.equal(threeWay("a", "b", "c"), "push"));
  test("first sync pushes", () => assert.equal(threeWay(undefined, "b", "c"), "push"));
  test("equal is same, even if both moved", () => assert.equal(threeWay("a", "b", "b"), "same"));
  test("custom equality", () => assert.equal(threeWay<string | null>(null, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00.000Z", sameDate), "same"));
});

describe("descriptions", () => {
  test("a plan card has the link, the summary and the notes under the marker", () => {
    const html = planDescription(plan, "Film at Flyefit\n\nBring the hoodie", { appUrl: "https://shotlisted.home.example.com", albumUrl: "https://immich.home.example.com/albums/a" });
    assert.match(html, /href="https:\/\/shotlisted\.home\.example\.com\/plans\/3f6c2a1e/);
    assert.match(html, /Nobody warned me &lt;about&gt; this/);
    assert.match(html, /open the album in Immich/);
    assert.match(html, /Posted<\/strong> 2026-12-01 · views 3,120/);
    assert.equal(extractNotes(html), "Film at Flyefit\n\nBring the hoodie");
    assert.deepEqual(linkOf(html), { kind: "plan", id: ID });
  });

  test("without APP_URL the card still carries a link ShotListed can read", () => {
    const html = planDescription(plan, "", {});
    assert.deepEqual(linkOf(html), { kind: "plan", id: ID });
  });

  test("notes survive Kan's editor rewriting the HTML", () => {
    const edited = `<p>whatever</p><hr><p><strong>${NOTES_MARKER}</strong></p><p>Line one &amp; two<br>next</p><ul><li><p>a point</p></li></ul><p></p><p></p><p></p><p>end  </p>`;
    assert.equal(extractNotes(edited), "Line one & two\nnext\n• a point\n\nend");
  });

  test("no marker, no notes", () => assert.equal(extractNotes("<p>just text</p>"), ""));
  test("html to text keeps line breaks", () => assert.equal(htmlToText("<p>a</p><p>b&nbsp;c</p>"), "a\nb c\n"));
  test("normalise", () => assert.equal(normaliseNotes("  a  \r\n\n\n\nb\n"), "a\n\nb"));
  test("links from idea paths", () => assert.deepEqual(linkOf(`<a href="https://x/ideas/${ID}">`), { kind: "idea", id: ID }));
});

describe("labels and shots", () => {
  test("labels follow the plan", () => {
    const base = { status: "filming" as const, shootDay: true, shots: [shot()], clipPack: { status: "none" as const }, build: "ready" as const };
    assert.deepEqual(desiredLabels(base), ["shootDay", "needsFilming"]);
    assert.deepEqual(desiredLabels({ ...base, shots: [shot({ doneByHand: true })] }), ["shootDay"]);
    assert.deepEqual(desiredLabels({ ...base, status: "editing", clipPack: { status: "ready" }, build: "failed" }), ["packReady", "failed"]);
  });

  test("checklist item text and structure", () => {
    assert.equal(shotItemTitle(shot()), "1. Me at the gym mirror · 3 s · film it");
    const a = structureOf([shot()]);
    assert.equal(structureOf([shot({ doneByHand: true })]), a); // ticks don't rebuild the checklist
    assert.notEqual(structureOf([shot({ beat: "Something else" })]), a);
  });
});
