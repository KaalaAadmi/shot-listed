// Pure helpers for Immich's asset records. No server imports, so tests and the UI can use them.
import type { AssetView } from "./types.ts";

/** The fields ShotListed reads from Immich's AssetResponseDto (v3). */
export type ImmichAsset = {
  id: string;
  type: "IMAGE" | "VIDEO" | "AUDIO" | "OTHER";
  originalFileName: string;
  originalMimeType?: string;
  fileCreatedAt: string;
  localDateTime?: string;
  /** v3: milliseconds or null. Earlier versions: "H:MM:SS.ffffff". */
  duration?: number | string | null;
  /** v3 has these on the asset; earlier versions only in exifInfo. */
  width?: number | null;
  height?: number | null;
  exifInfo?: { exifImageWidth?: number | null; exifImageHeight?: number | null } | null;
  isTrashed?: boolean;
  visibility?: string;
};

export const immichKind = (a: Pick<ImmichAsset, "type">): "photo" | "video" => (a.type === "VIDEO" ? "video" : "photo");

/** Seconds, from v3's milliseconds or the older "0:00:12.345000" text; null for photos and unknowns. */
export function durationSeconds(d: ImmichAsset["duration"]): number | null {
  if (d == null) return null;
  if (typeof d === "number") return d > 0 ? Math.round(d) / 1000 : null;
  const m = d.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (!m) return null;
  const s = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return s > 0 ? Math.round(s * 1000) / 1000 : null;
}

export function sizeOf(a: ImmichAsset): { width: number | null; height: number | null } {
  return { width: a.width ?? a.exifInfo?.exifImageWidth ?? null, height: a.height ?? a.exifInfo?.exifImageHeight ?? null };
}

export function assetView(a: ImmichAsset, excluded: boolean): AssetView {
  return {
    id: a.id,
    kind: immichKind(a),
    filename: a.originalFileName,
    contentType: a.originalMimeType ?? (a.type === "VIDEO" ? "video/mp4" : "image/jpeg"),
    takenAt: a.localDateTime ?? a.fileCreatedAt ?? null,
    durationS: durationSeconds(a.duration),
    ...sizeOf(a),
    url: `/api/media/assets/${a.id}/thumbnail`,
    thumb: true,
    excluded,
  };
}
