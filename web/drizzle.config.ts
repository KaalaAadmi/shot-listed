import { defineConfig } from "drizzle-kit";

// `npm run db:generate` compares src/lib/schema.ts with drizzle/ and writes the next migration.
// The app applies pending migrations itself when it starts (src/instrumentation.ts).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost/shotlisted" },
});
