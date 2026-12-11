"""Jobs `ingest-inspiration` and `analyse-inspiration` (docs/TRD.md §4)."""

import shutil
import tempfile
from pathlib import Path

import yt_dlp

from .clients import HostApi, Immich
from .models import Vision
from .prompts import render
from .watch import Transcriber, watch

FOLDER = "inspirations"  # under DATA_DIR


def meta_of(info: dict) -> dict:
    """The facts yt-dlp found, in the shape POST /api/host/inspirations/{id}/ingested takes. Missing counts are None."""

    def count(key: str) -> int | None:
        v = info.get(key)
        return int(v) if isinstance(v, (int, float)) and v >= 0 else None

    track = (info.get("track") or "").strip()
    return {
        "creator": (info.get("uploader") or info.get("channel") or "").strip()[:100],
        "caption": (info.get("description") or info.get("title") or "")[:5000],
        "views": count("view_count"),
        "likes": count("like_count"),
        "comments": count("comment_count"),
        "durationS": float(info["duration"]) if info.get("duration") else None,
        "audio": {"title": track[:200] or "unknown", "isOriginal": track.lower().startswith("original audio") if track else None},
    }


def stats_text(meta: dict | None) -> str:
    """Same text as the web app's statsText."""
    if not meta:
        return ""

    def n(v: int | None) -> str:
        return "unknown" if v is None else f"{v:,}"

    return f"Views {n(meta['views'])} · Likes {n(meta['likes'])} · Comments {n(meta['comments'])} · Shares unknown"


def download(url: str, folder: Path, cookies: str | None) -> tuple[Path, dict]:
    opts = {"outtmpl": str(folder / "reel.%(ext)s"), "format": "best[ext=mp4]/best", "quiet": True, "noprogress": True, "noplaylist": True}
    if cookies:
        opts["cookiefile"] = cookies
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        return Path(ydl.prepare_filename(info)), info


def ingest_inspiration(job: dict, api: HostApi, data_dir: Path, cookies: str | None) -> None:
    """Downloads the reel to DATA_DIR/inspirations/<id>.mp4 on the K8 Plus."""
    run, insp_id = job.get("runId"), job["payload"]["inspirationId"]
    row = api.inspiration(insp_id)
    api.event(run, "Downloading", "running")
    relative = f"{FOLDER}/{insp_id}.mp4"
    dest = data_dir / relative
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        try:
            path, info = download(row["url"], Path(tmp), cookies)
        except yt_dlp.utils.DownloadError as err:
            # Usually Instagram challenging the IP or expired cookies. The Inbox offers picking the reel from Immich instead.
            api.event(run, "Downloading", "failed", error=str(err))
            raise
        shutil.move(path, dest)
    api.ingested(insp_id, relative, meta_of(info))


def analyse_inspiration(job: dict, api: HostApi, immich: Immich, vision: Vision, transcribe: Transcriber, data_dir: Path) -> None:
    run, insp_id = job.get("runId"), job["payload"]["inspirationId"]
    row = api.inspiration(insp_id)
    meta = row["meta"]
    api.event(run, "Watching", "running")
    with tempfile.TemporaryDirectory() as tmp:
        if row.get("videoFile"):
            path = data_dir / row["videoFile"]
            if not path.exists():
                api.event(run, "Watching", "failed", error="the downloaded reel is gone from the K8 Plus")
                raise RuntimeError("the downloaded reel is gone from the K8 Plus: share it again, or save it to your phone and pick it from Immich")
        elif row.get("immichAssetId"):
            path = immich.download(row["immichAssetId"], Path(tmp) / "reel")
        else:
            raise RuntimeError("this reel has no video yet")
        try:
            seen = watch(path, transcribe)
            prompt = render(
                "inspiration-analysis",
                {
                    "creatorCaption": meta["caption"] if meta else "",
                    "stats": stats_text(meta),
                    "audioTitle": meta["audio"]["title"] if meta else "unknown",
                    "note": row["note"],
                    "duration": f"{seen.duration:.1f}",
                    "transcript": seen.transcript or "(no speech)",
                },
            )
            result = vision.ask(prompt, seen.frames, seen.labels)
        except Exception as err:
            api.event(run, "Watching", "failed", error=str(err))
            raise
    api.analysed(insp_id, result)
