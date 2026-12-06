// Edits in ShotListed reach Kan a few seconds later instead of waiting for the worker's 30-second
// sync. Kept apart from kan-sync.ts so plans.ts and ideas.ts can call it without an import cycle.

let timer: ReturnType<typeof setTimeout> | undefined;
let quiet = 0;

/** Schedules a sync in `ms` (edits close together share one). Does nothing without KAN_API_KEY. */
export function kickKanSync(ms = 3000): void {
  if (quiet > 0 || !process.env.KAN_API_KEY) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    import("./kan-sync.ts")
      .then((m) => m.syncKan())
      .catch((err: unknown) => console.error("Kan sync failed:", err));
  }, ms);
  timer.unref?.();
}

/** The sync's own writes must not schedule another sync. */
export async function withoutKicks<T>(fn: () => Promise<T>): Promise<T> {
  quiet++;
  try {
    return await fn();
  } finally {
    quiet--;
  }
}
