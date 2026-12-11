import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { callEndpoint, modelChain, parseJsonReply, type Endpoint } from "../src/lib/llm.ts";

const local: Endpoint = { name: "AI box", baseUrl: "http://ai-box:8080/v1/", model: "qwen", timeoutMs: 1000 };
const cloud: Endpoint = { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or", model: "google/gemini", timeoutMs: 1000, extra: { provider: { require_parameters: true } } };
const args = { system: "sys", parts: [{ text: "hello" }], schema: { type: "object" }, temperature: 0.2 };

const reply = (content: string, status = 200) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status });

describe("parseJsonReply", () => {
  test("plain, fenced, after a think block, or after a sentence", () => {
    assert.deepEqual(parseJsonReply('{"a":1}'), { a: 1 });
    assert.deepEqual(parseJsonReply('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(parseJsonReply('<think>hmm {"no":0}</think>\n{"a":1}'), { a: 1 });
    assert.deepEqual(parseJsonReply('Here you go: {"a":{"b":2}} done'), { a: { b: 2 } });
  });

  test("not JSON is an error", () => {
    assert.throws(() => parseJsonReply("sorry, I can't"), /wasn't JSON/);
  });
});

describe("callEndpoint", () => {
  test("sends an OpenAI-style request with the schema and images", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return reply('{"ok":true}');
    }) as typeof fetch;
    const out = await callEndpoint(cloud, { ...args, parts: [{ text: "look" }, { image: { mimeType: "image/jpeg", base64: "AAAA" } }] }, fake);
    assert.deepEqual(out, { ok: true });
    assert.equal(sent!.url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal((sent!.init.headers as Record<string, string>).Authorization, "Bearer sk-or");
    const body = JSON.parse(String(sent!.init.body));
    assert.equal(body.model, "google/gemini");
    assert.deepEqual(body.response_format.json_schema.schema, { type: "object" });
    assert.deepEqual(body.provider, { require_parameters: true });
    assert.equal(body.max_tokens, 8192); // never unbounded: OpenRouter would reserve 65k tokens of credit
    assert.equal(body.messages[0].content, "sys");
    assert.equal(body.messages[1].content[1].image_url.url, "data:image/jpeg;base64,AAAA");
  });

  test("text-only calls send a plain string and no key header", async () => {
    let init: RequestInit | null = null;
    await callEndpoint(local, args, (async (url: string, i: RequestInit) => {
      assert.equal(url, "http://ai-box:8080/v1/chat/completions");
      init = i;
      return reply("{}");
    }) as typeof fetch);
    assert.equal(JSON.parse(String(init!.body)).messages[1].content, "hello");
    assert.equal((init!.headers as Record<string, string>).Authorization, undefined);
  });
});

describe("concurrency", () => {
  test("never more than the limit in flight; the rest wait their turn", async () => {
    let inFlight = 0;
    let peak = 0;
    const slow = (async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return reply('{"ok":1}');
    }) as typeof fetch;
    const box = { ...local, baseUrl: "http://gate-test:8080/v1", concurrency: 2 };
    const out = await Promise.all(Array.from({ length: 6 }, () => callEndpoint(box, args, slow)));
    assert.equal(out.length, 6);
    assert.equal(peak, 2);
  });

  test("a failed call frees its slot", async () => {
    const box = { ...local, baseUrl: "http://gate-test-2:8080/v1", concurrency: 1 };
    await assert.rejects(callEndpoint(box, args, (async () => reply("x", 500)) as typeof fetch));
    assert.deepEqual(await callEndpoint(box, args, (async () => reply('{"a":1}')) as typeof fetch), { a: 1 });
  });
});

describe("models that refuse a temperature", () => {
  test("retries once without it, then remembers", async () => {
    const bodies: Record<string, unknown>[] = [];
    const claude = { ...cloud, model: "anthropic/claude-sonnet-5.5" };
    const fake = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if ("temperature" in body) return new Response('{"error":{"message":"No endpoints found that can handle the requested parameters.","code":404}}', { status: 404 });
      return reply('{"ok":1}');
    }) as typeof fetch;
    assert.deepEqual(await callEndpoint(claude, args, fake), { ok: 1 });
    assert.deepEqual(await callEndpoint(claude, args, fake), { ok: 1 });
    assert.deepEqual(bodies.map((b) => "temperature" in b), [true, false, false]);
  });

  test("other 404s are errors", async () => {
    await assert.rejects(callEndpoint({ ...cloud, model: "nope/x" }, args, (async () => new Response("model not found", { status: 404 })) as typeof fetch), /returned 404/);
  });
});

describe("modelChain", () => {
  test("falls back to the next endpoint and says who answered", async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      if (url.startsWith("http://ai-box")) throw new TypeError("fetch failed");
      return reply('{"from":"cloud"}');
    }) as typeof fetch;
    const m = modelChain([local, cloud], fake);
    assert.deepEqual(await m.generateJson(args), { from: "cloud" });
    assert.equal(m.label, "OpenRouter (google/gemini)");
    assert.equal(calls.length, 2);
  });

  test("uses the first endpoint when it answers", async () => {
    const m = modelChain([local, cloud], (async () => reply('{"from":"box"}')) as typeof fetch);
    assert.deepEqual(await m.generateJson(args), { from: "box" });
    assert.equal(m.label, "AI box (qwen)");
  });

  test("reports every failure when all fail", async () => {
    const m = modelChain([local, cloud], (async () => reply("nope", 500)) as typeof fetch);
    await assert.rejects(m.generateJson(args), /AI box returned 500.*OpenRouter returned 500/);
  });

  test("needs at least one endpoint", () => {
    assert.throws(() => modelChain([]), /No model is set up/);
  });
});
