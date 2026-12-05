// The Postgres data layer against a real Postgres (PGlite, in-process), with the app's migrations.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "../src/lib/schema.ts";
import { useDb, cleanupIfDue } from "../src/lib/db.ts";
import { claim, complete, enqueue, fail, heartbeat, MAX_ATTEMPTS } from "../src/lib/jobs.ts";
import { applyStep, getRuns, recordStep, startRun } from "../src/lib/runs.ts";

const client = new PGlite();
const d = drizzle(client, { schema });

before(async () => {
  await migrate(d, { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  useDb(d);
});
after(() => client.close());

describe("jobs", () => {
  test("claims the oldest queued job once, with a lease", async () => {
    const first = await enqueue("describe-final", { finalId: "a" });
    await enqueue("clip-pack", { planId: "b" });
    const job = await claim();
    assert.equal(job?.id, first);
    assert.equal(job?.status, "running");
    assert.equal(job?.attempts, 1);
    assert.ok(job!.leaseUntil! > new Date());
    const second = await claim();
    assert.equal(second?.type, "clip-pack");
    assert.equal(await claim(), null);
    assert.equal(await heartbeat(first), true);
    await complete(first);
    assert.equal(await heartbeat(first), false);
  });

  const settle = () => d.update(schema.jobs).set({ status: "done" });

  test("an expired lease goes back to the queue, then fails after MAX_ATTEMPTS", async () => {
    await settle();
    const id = await enqueue("check-take", { planId: "p" });
    let now = Date.now() + 3600_000; // well past every lease handed out above
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      const job = await claim(new Date(now));
      assert.equal(job?.id, id, `attempt ${i}`);
      now += 11 * 60_000;
    }
    assert.equal(await claim(new Date(now)), null);
    const [row] = await d.select().from(schema.jobs).where(eq(schema.jobs.id, id));
    assert.equal(row.status, "failed");
    assert.equal(row.error, "Lease expired");
  });

  test("fail requeues until the last attempt", async () => {
    await settle();
    const id = await enqueue("ingest-inspiration", { inspirationId: "i" });
    const later = (h: number) => new Date(Date.now() + h * 3600_000);
    await claim(later(10));
    assert.equal((await fail(id, "boom"))?.status, "queued");
    await claim(later(11));
    await claim(later(12)); // the lease from 11 h has expired, so it is handed out again
    const [row] = await d.select().from(schema.jobs).where(eq(schema.jobs.id, id));
    assert.equal(row.attempts, 3);
    assert.equal((await fail(id, "boom again"))?.status, "failed");
  });

  test("cleanup forgets finished jobs after 30 days", async () => {
    const id = await enqueue("clip-pack", {});
    await complete(id);
    await d.update(schema.jobs).set({ updatedAt: new Date(Date.now() - 31 * 86400_000) }).where(eq(schema.jobs.id, id));
    await cleanupIfDue(Date.now() + 7200_000);
    assert.equal((await d.select().from(schema.jobs).where(eq(schema.jobs.id, id))).length, 0);
  });
});

describe("runs", () => {
  test("records step events and stamps the run finished", async () => {
    const id = await startRun("inspiration", crypto.randomUUID(), ["Downloading", "Watching"]);
    await recordStep(id, "Downloading", { status: "running" });
    await recordStep(id, "Downloading", { status: "done", summary: "From @someone" });
    await recordStep(id, "Nope", { status: "done" }); // unknown steps are ignored
    let steps = (await getRuns([id])).get(id)!;
    assert.equal(steps[0].status, "done");
    assert.equal(steps[0].summary, "From @someone");
    assert.ok(steps[0].startedAt && steps[0].finishedAt);
    await recordStep(id, "Watching", { status: "failed", error: "x".repeat(400) });
    steps = (await getRuns([id])).get(id)!;
    assert.equal(steps[1].error?.length, 300);
    const [run] = await d.select().from(schema.runs).where(eq(schema.runs.id, id));
    assert.ok(run.finishedAt);
  });

  test("applyStep leaves other steps alone", () => {
    const steps = applyStep([{ name: "a", status: "waiting" }, { name: "b", status: "waiting" }], "b", { status: "running" }, new Date(0));
    assert.deepEqual(steps[0], { name: "a", status: "waiting" });
    assert.equal(steps[1].startedAt, "1970-01-01T00:00:00.000Z");
  });

  test("an event for a forgotten run is not an error", async () => {
    await recordStep(crypto.randomUUID(), "Anything", { status: "done" });
  });
});
