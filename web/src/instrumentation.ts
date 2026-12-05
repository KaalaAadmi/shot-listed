// Runs once when the server starts: brings the database up to date before the first request.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_URL) return;
  const { migrateDatabase } = await import("./lib/migrate");
  await migrateDatabase();
}
