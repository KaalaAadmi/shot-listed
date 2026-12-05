"use client";

import { useCallback, useEffect, useState } from "react";
import type { AssetView } from "@/lib/types";
import { duration } from "../immich-picker";

type Page = { items: AssetView[]; nextPage: number | null };
type Filter = "all" | "photo" | "video";

async function fetchPage(filter: Filter, q: string, page?: number): Promise<Page | Error> {
  try {
    const qs = new URLSearchParams({ limit: "48" });
    if (filter !== "all") qs.set("kind", filter);
    if (q) qs.set("q", q);
    if (page) qs.set("page", String(page));
    const res = await fetch(`/api/media/assets?${qs}`);
    const body = await res.json();
    if (!res.ok) return new Error(body.error ?? "Could not load the library");
    return body as Page;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Your Immich library as the planner sees it. Immich backs up, organises and searches; here you can
 * browse, search in plain words and leave things out of plans.
 */
export function LibraryView() {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<AssetView[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<AssetView | null>(null);
  const [saving, setSaving] = useState(false);

  const apply = useCallback((result: Page | Error, page?: number) => {
    if (result instanceof Error) {
      setError(result.message);
    } else {
      setItems((prev) => (page ? [...prev, ...result.items] : result.items));
      setNext(result.nextPage);
      setError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    let current = true;
    void fetchPage(filter, q).then((result) => current && apply(result));
    return () => {
      current = false;
    };
  }, [filter, q, apply]);

  async function setExcluded(a: AssetView, excluded: boolean) {
    setSaving(true);
    const res = await fetch(`/api/media/assets/${a.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ excluded }),
    });
    const json = await res.json();
    setSaving(false);
    if (!res.ok) return setError(json.error ?? "Could not save that");
    const updated = json.asset as AssetView;
    setItems((prev) => prev.map((x) => (x.id === a.id ? updated : x)));
    setOpen(updated);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
        <p className="text-sm text-muted">
          Everything in your Immich timeline. Your phone backs up to Immich; plans pick clips from here using Immich&apos;s smart search.
        </p>
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setLoading(true);
          setQ(search.trim());
        }}
      >
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search in plain words: gym mirror selfie"
          className="min-w-0 flex-1 rounded-lg border border-line bg-transparent px-3 py-2 text-sm"
        />
        {q && (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setLoading(true);
              setQ("");
            }}
            className="rounded-lg border border-line px-3 text-sm text-muted"
          >
            Clear
          </button>
        )}
      </form>

      <div className="flex gap-2 text-sm" role="tablist">
        {(["all", "photo", "video"] as const).map((f) => (
          <button
            key={f}
            role="tab"
            aria-selected={filter === f}
            onClick={() => {
              if (f === filter) return;
              setLoading(true);
              setFilter(f);
            }}
            className={`rounded-full border px-3 py-1 ${filter === f ? "border-accent bg-accent-soft text-foreground" : "border-line text-muted"}`}
          >
            {f === "all" ? "All" : f === "photo" ? "Photos" : "Videos"}
          </button>
        ))}
      </div>

      {error && <p className="rounded-lg border border-bad/40 p-3 text-sm text-bad">{error}</p>}

      {!loading && items.length === 0 && !error && (
        <p className="rounded-xl border border-dashed border-line p-10 text-center text-sm text-muted">
          {q ? "Nothing matches that." : "Immich has nothing in the timeline yet. Turn on backup in the Immich app."}
        </p>
      )}

      <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-6">
        {items.map((a) => (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => setOpen(a)}
              className={`relative block aspect-[9/16] w-full overflow-hidden rounded-md bg-line ${a.excluded ? "opacity-40" : ""}`}
              aria-label={a.filename}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- streamed from Immich, no optimiser */}
              <img src={a.url} alt="" loading="lazy" className="h-full w-full object-cover" />
              {a.kind === "video" && (
                <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 text-[10px] text-white">{duration(a.durationS) || "Video"}</span>
              )}
              {a.excluded && <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[10px] text-white">Left out</span>}
            </button>
          </li>
        ))}
      </ul>

      {next && (
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            void fetchPage(filter, q, next).then((r) => apply(r, next));
          }}
          className="self-center rounded-lg border border-line px-4 py-2 text-sm"
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}

      {open && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/80 p-4" onClick={() => setOpen(null)} role="dialog" aria-modal="true" aria-label={open.filename}>
          <div className="flex max-h-full w-full max-w-md flex-col gap-3" onClick={(e) => e.stopPropagation()}>
            {open.kind === "video" ? (
              <video src={`/api/media/assets/${open.id}/video`} poster={`/api/media/assets/${open.id}/preview`} controls playsInline autoPlay className="max-h-[70vh] w-full rounded-lg bg-black" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/media/assets/${open.id}/preview`} alt={open.filename} className="max-h-[70vh] w-full rounded-lg object-contain" />
            )}
            <label className="flex items-center gap-2 rounded-lg bg-white/10 p-3 text-sm text-white">
              <input type="checkbox" checked={open.excluded} disabled={saving} onChange={(e) => void setExcluded(open, e.target.checked)} />
              Never use in plans
            </label>
            <div className="flex items-center gap-3 text-sm text-white">
              <span className="min-w-0 flex-1 truncate">
                {open.filename}
                {open.takenAt ? ` · ${new Date(open.takenAt).toLocaleDateString()}` : ""}
              </span>
              <a href={`/api/media/assets/${open.id}/original`} className="underline">
                Original
              </a>
              <button type="button" onClick={() => setOpen(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
