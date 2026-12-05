"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AssetView } from "@/lib/types";

type Page = { items: AssetView[]; nextPage: number | null };

async function fetchPage(kind: "photo" | "video" | undefined, q: string, page?: number): Promise<Page | Error> {
  try {
    const qs = new URLSearchParams({ limit: "24" });
    if (kind) qs.set("kind", kind);
    if (q) qs.set("q", q);
    if (page) qs.set("page", String(page));
    const res = await fetch(`/api/media/assets?${qs}`);
    const body = await res.json();
    if (!res.ok) return new Error(body.error ?? "Couldn't reach Immich");
    return body as Page;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/** Sends a file to Immich through ShotListed, for when the phone hasn't backed it up yet. */
export function uploadToImmich(file: File, onProgress: (p: number) => void): Promise<AssetView> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/media/upload");
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-Last-Modified", String(file.lastModified));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: { asset?: AssetView; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // an HTML error page from a proxy
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.asset) resolve(body.asset);
      else reject(new Error(body.error ?? (xhr.status === 413 ? "That file is too big for the tunnel; open ShotListed over Tailscale to upload it" : `Upload failed (${xhr.status})`)));
    };
    xhr.onerror = () => reject(new Error("Upload failed: lost the connection"));
    xhr.send(file);
  });
}

export function duration(s: number | null): string {
  if (!s) return "";
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, "0")}`;
}

/**
 * A button that opens your Immich library, newest first, with smart search. Picking an item calls
 * `onPick`. Exported reels and takes reach Immich from your phone's backup; "Upload a file" covers the rest.
 */
export function ImmichPicker({
  label,
  onPick,
  kind = "video",
  disabled,
  className,
}: {
  label: string;
  onPick: (asset: AssetView) => void | Promise<void>;
  kind?: "photo" | "video";
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AssetView[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = useCallback((r: Page | Error, page?: number) => {
    if (r instanceof Error) setError(r.message);
    else {
      setItems((prev) => (page ? [...prev, ...r.items] : r.items));
      setNext(r.nextPage);
      setError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    let current = true;
    void fetchPage(kind, q).then((r) => current && apply(r));
    return () => {
      current = false;
    };
  }, [open, kind, q, apply]);

  const loadMore = (page: number) => {
    setLoading(true);
    void fetchPage(kind, q, page).then((r) => apply(r, page));
  };

  async function pick(a: AssetView) {
    setOpen(false);
    await onPick(a);
  }

  async function upload(file: File) {
    setError(null);
    setProgress(0);
    try {
      const asset = await uploadToImmich(file, setProgress);
      setProgress(null);
      await pick(asset);
    } catch (err) {
      setProgress(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <button type="button" disabled={disabled} onClick={() => setOpen(true)} className={className ?? "rounded-lg border border-line px-4 py-2.5 text-sm font-medium disabled:opacity-50"}>
        {label}
      </button>
      {open && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/70 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={label} onClick={() => progress === null && setOpen(false)}>
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-3 overflow-hidden rounded-t-2xl bg-background p-4 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold">{label}</h2>
              <button type="button" onClick={() => setOpen(false)} disabled={progress !== null} className="text-sm text-muted">
                Close
              </button>
            </div>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setQ(search.trim());
              }}
            >
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search Immich: gym mirror at night" className="min-w-0 flex-1 rounded-lg border border-line bg-transparent px-3 py-2 text-sm" />
              <button type="button" onClick={() => fileRef.current?.click()} disabled={progress !== null} className="rounded-lg border border-line px-3 text-sm">
                {progress === null ? "Upload a file" : `${Math.round(progress * 100)}%`}
              </button>
              <input ref={fileRef} type="file" accept={kind === "video" ? "video/*,.mov,.mp4" : "image/*"} className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
            </form>
            {error && <p className="text-sm text-bad">{error}</p>}
            <p className="text-xs text-muted">Newest first. Just exported it? Give your phone a minute to back it up to Immich, or upload the file.</p>
            <ul className="grid grid-cols-3 gap-1.5 overflow-y-auto sm:grid-cols-4">
              {items.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => void pick(a)} className="relative block aspect-[9/16] w-full overflow-hidden rounded-md bg-line" aria-label={a.filename}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- streamed from Immich, no optimiser */}
                    <img src={a.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    {a.durationS ? <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 text-[10px] text-white">{duration(a.durationS)}</span> : null}
                    {a.takenAt && <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[10px] text-white">{new Date(a.takenAt).toLocaleDateString()}</span>}
                  </button>
                </li>
              ))}
            </ul>
            {!loading && !items.length && !error && <p className="py-6 text-center text-sm text-muted">Nothing found.</p>}
            {next && (
              <button type="button" disabled={loading} onClick={() => loadMore(next)} className="self-center rounded-lg border border-line px-4 py-2 text-sm">
                {loading ? "Loading…" : "Load more"}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
