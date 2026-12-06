import { after } from "next/server";

/**
 * Runs `fn` after the response, like `after()`, but also works outside a request (the Kan sync runs
 * from a timer). Never throws.
 */
export function background(fn: () => unknown): void {
  const run = () => Promise.resolve().then(fn).catch((err: unknown) => console.error("Background task failed:", err));
  try {
    after(run);
  } catch {
    setTimeout(run, 0);
  }
}
