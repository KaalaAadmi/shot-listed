import "server-only";
import { env } from "./env.ts";

/** A phone notification through ntfy when NTFY_TOPIC is set. Never throws: a missed buzz must not fail the work. */
export async function notify(message: string, path?: string): Promise<void> {
  const { NTFY_TOPIC, NTFY_URL, APP_URL } = env();
  if (!NTFY_TOPIC) return;
  const click = path && APP_URL ? `${APP_URL.replace(/\/$/, "")}${path}` : undefined;
  await fetch(`${NTFY_URL.replace(/\/$/, "")}/${encodeURIComponent(NTFY_TOPIC)}`, {
    method: "POST",
    body: message,
    headers: { Title: "ShotListed", ...(click ? { Click: click } : {}) },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}
