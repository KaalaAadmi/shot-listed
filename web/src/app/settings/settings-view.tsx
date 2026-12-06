"use client";

import { useEffect, useState } from "react";

type Status = {
  immich: { ok: boolean; version: string | null; error: string | null };
  models: {
    local: "not set" | "online" | "offline";
    cloud: "set" | "not set";
    writer: { route: string; local: string; cloud: string };
    vision: { route: string; local: string; cloud: string };
  };
  kan: { configured: false } | { configured: true; at: string; ok: boolean; error: string | null; cards: number; changes: number };
};

function kanText(k: Status["kan"]): string {
  if (!k.configured) return "Not set up (KAN_API_KEY)";
  if (!k.at) return "Waiting for the first sync";
  const when = new Date(k.at).toLocaleTimeString();
  return k.ok ? `Synced at ${when} · ${k.cards} cards` : `Last sync failed at ${when}: ${k.error}`;
}

const ROUTE = { auto: "AI box, then OpenRouter if it fails", local: "AI box only", cloud: "OpenRouter only" } as Record<string, string>;

function Dot({ ok }: { ok: boolean | null }) {
  return <span className={`h-2 w-2 shrink-0 rounded-full ${ok === null ? "bg-line" : ok ? "bg-ok" : "bg-bad"}`} aria-hidden />;
}

/** What ShotListed is connected to on the homelab. Changed in deploy/.env, not here. */
export function SettingsView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/status")
      .then(async (r) => (r.ok ? setStatus((await r.json()) as Status) : setError("Couldn't check the connections")))
      .catch(() => setError("Couldn't check the connections"));
  }, []);

  const m = status?.models;
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted">
          Your library is Immich and the models run on the AI box, with OpenRouter as the fallback. These are set in the homelab&apos;s
          deploy/.env; this shows what is working.
        </p>
      </div>

      {error && <p className="text-sm text-bad">{error}</p>}

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">Connections</h2>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
          <li className="flex items-center gap-3 p-4">
            <Dot ok={status ? status.immich.ok : null} />
            <span className="font-medium">Immich</span>
            <span className="min-w-0 truncate text-muted">
              {!status ? "Checking…" : status.immich.ok ? `Connected · ${status.immich.version}` : status.immich.error}
            </span>
          </li>
          <li className="flex items-center gap-3 p-4">
            <Dot ok={m ? (m.local === "not set" ? null : m.local === "online") : null} />
            <span className="font-medium">AI box</span>
            <span className="text-muted">{!m ? "Checking…" : m.local === "not set" ? "Not set up yet (LLM_BASE_URL)" : m.local === "online" ? "Online" : "Not answering"}</span>
          </li>
          <li className="flex items-center gap-3 p-4">
            <Dot ok={status ? (status.kan.configured ? status.kan.ok : null) : null} />
            <span className="font-medium">Kan</span>
            <span className="min-w-0 truncate text-muted">{status ? kanText(status.kan) : "Checking…"}</span>
          </li>
          <li className="flex items-center gap-3 p-4">
            <Dot ok={m ? (m.cloud === "set" ? true : null) : null} />
            <span className="font-medium">OpenRouter</span>
            <span className="text-muted">{!m ? "Checking…" : m.cloud === "set" ? "Key set" : "No key (OPENROUTER_API_KEY)"}</span>
          </li>
        </ul>
      </section>

      {m && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Models</h2>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
            {(
              [
                ["Writer", "captions, plans, chats, scores", m.writer],
                ["Vision", "describing reels, grading clips, checking takes", m.vision],
              ] as const
            ).map(([name, what, r]) => (
              <li key={name} className="flex flex-col gap-1 p-4">
                <span>
                  <span className="font-medium">{name}</span> <span className="text-muted">· {what}</span>
                </span>
                <span className="text-muted">{ROUTE[r.route] ?? r.route}</span>
                <span className="text-xs text-muted">
                  AI box: {r.local} · OpenRouter: {r.cloud}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
