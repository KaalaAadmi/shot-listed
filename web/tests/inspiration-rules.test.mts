// Share links, concept checks and the viability score (prompts/viability-judge.md "Code checks").
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  checkConcept,
  shortcodeOf,
  viabilityOf,
  type Concept,
  type Judged,
} from "../src/lib/inspiration-rules.ts";

describe("shortcodeOf", () => {
  test("reads reel, post and profile-prefixed links", () => {
    assert.equal(shortcodeOf("https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=abc"), "C1a2B3c4D5e");
    assert.equal(shortcodeOf("https://instagram.com/p/Abcde_-12/"), "Abcde_-12");
    assert.equal(shortcodeOf("https://www.instagram.com/someone/reel/XyZ12345/"), "XyZ12345");
  });
  test("refuses other sites and non-reel pages", () => {
    assert.equal(shortcodeOf("https://evil.example/reel/C1a2B3c4D5e/"), null);
    assert.equal(shortcodeOf("https://www.instagram.com/someone/"), null);
    assert.equal(shortcodeOf("not a link"), null);
  });
});

const concept = (over: Partial<Concept> = {}): Concept => ({
  title: "t",
  format: "skit",
  hook: "h",
  lengthSeconds: 10,
  why: "w",
  beats: [
    { n: 7, seconds: 5, shows: "a", onScreenText: "", spoken: "", sound: "" },
    { n: 9, seconds: 15, shows: "b", onScreenText: "", spoken: "", sound: "" },
  ],
  onScreenText: [],
  audio: { idea: "", searchTerms: [] },
  ...over,
});

describe("checkConcept", () => {
  test("renumbers beats and scales seconds to the length", () => {
    const c = checkConcept(concept(), "unknown");
    assert.deepEqual(c.beats.map((b) => b.n), [1, 2]);
    assert.deepEqual(c.beats.map((b) => b.seconds), [2.5, 7.5]);
  });
  test("leaves seconds alone when within a second", () => {
    const c = checkConcept(concept({ lengthSeconds: 20.5 }), "unknown");
    assert.deepEqual(c.beats.map((b) => b.seconds), [5, 15]);
  });
  test("a vague sound falls back to Instagram's name", () => {
    assert.equal(checkConcept(concept(), "Original audio - gym").audio.idea, "Original audio - gym");
    assert.equal(checkConcept(concept(), "unknown").audio.idea, "");
  });
});

const judged = (n: number, over: Partial<Judged> = {}): Judged => ({
  nicheFit: { score: n, why: "" },
  effort: { score: n, why: "" },
  formatFreshness: { score: n, why: "", similarRecentPost: "" },
  sharePotential: { score: n, why: "" },
  twist: "",
  reason: "r",
  ...over,
});

describe("viabilityOf", () => {
  test("weights add up to 100", () => {
    assert.equal(viabilityOf(judged(10), "other").score, 100);
    assert.equal(viabilityOf(judged(5), "other").score, 50);
  });
  test("make now needs 70+ and no twist; a twist makes it 'twist'", () => {
    assert.equal(viabilityOf(judged(8), "other").verdict, "make");
    assert.equal(viabilityOf(judged(8, { twist: "do it in a gym" }), "other").verdict, "twist");
  });
  test("under 45 skips someone else's reel but never your own idea", () => {
    assert.equal(viabilityOf(judged(3), "other").verdict, "skip");
    assert.equal(viabilityOf(judged(3), "own").verdict, "twist");
  });
  test("a stale format vetoes a high score", () => {
    const j = judged(9, { formatFreshness: { score: 2, why: "", similarRecentPost: "Gym anime" } });
    const v = viabilityOf(j, "other");
    assert.equal(v.verdict, "skip");
    assert.equal(v.vetoedBy, "formatFreshness");
    assert.equal(viabilityOf(j, "own").vetoedBy, undefined);
  });
  test("an ordinary reel that fits passes; clips you already have don't count", () => {
    const fits = judged(5, { nicheFit: { score: 7, why: "" } });
    assert.equal(viabilityOf(fits, "other").verdict, "twist");
    assert.equal(viabilityOf(fits, "other").factors.clipCoverage, undefined);
  });
  test("factor scores are clamped to 0–10", () => {
    assert.equal(viabilityOf(judged(50), "other").score, 100);
  });
});

