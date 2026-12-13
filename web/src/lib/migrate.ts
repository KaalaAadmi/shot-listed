import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** Errors that mean Postgres isn't up yet (still starting after a reboot), not that something is wrong. */
const NOT_UP_YET = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT", "57P03", "CONNECT_TIMEOUT"]);

function codeOf(err: unknown): string | undefined {
  for (let e: unknown = err; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && NOT_UP_YET.has(code)) return code;
  }
  return undefined;
}

/** Applies drizzle/*.sql that haven't run yet. Safe to run on every start; a second container waits on the lock. */
export async function migrateDatabase(url = process.env.DATABASE_URL!): Promise<void> {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await migrate(drizzle(client), { migrationsFolder: path.join(process.cwd(), "drizzle") });
  } finally {
    await client.end();
  }
}

/**
 * At start-up: after a reboot ShotListed can come up before Postgres. Wait for it (every 3 s, up to `waitS`), then
 * give up and exit, so Docker restarts the container cleanly instead of leaving a server that fails every request.
 */
export async function migrateWhenUp(waitS = 180, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const deadline = Date.now() + waitS * 1000;
  for (let attempt = 1; ; attempt++) {
    try {
      await migrateDatabase();
      if (attempt > 1) console.log(`Postgres is up; database ready (attempt ${attempt})`);
      return;
    } catch (err) {
      const code = codeOf(err);
      if (!code) throw err;
      if (Date.now() >= deadline) {
        console.error(`Postgres still unreachable after ${waitS} s (${code}); exiting so Docker restarts ShotListed`);
        process.exit(1);
      }
      if (attempt === 1) console.log(`Waiting for Postgres (${code})…`);
      await sleep(3000);
    }
  }
}
