"""How the worker "watches" a reel without a video model: frames every 1.5 s plus a Whisper transcript.
Used for your final cuts (describe-final) and for shared reels (analyse-inspiration)."""

import logging
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import httpx

from . import media

log = logging.getLogger("pipeline")


class Transcriber(Protocol):
    def __call__(self, audio: Path) -> list[dict]: ...  # [{"start": 0.0, "end": 2.1, "text": "..."}]


def remote_whisper(url: str, model: str = "whisper-1", http: httpx.Client | None = None) -> Transcriber:
    """An OpenAI-compatible /v1/audio/transcriptions server, e.g. speaches or whisper.cpp on the AI box."""
    client = http or httpx.Client(timeout=600)

    def run(audio: Path) -> list[dict]:
        with audio.open("rb") as f:
            res = client.post(
                f"{url.rstrip('/')}/audio/transcriptions",
                data={"model": model, "response_format": "verbose_json"},
                files={"file": (audio.name, f, "audio/wav")},
            )
        res.raise_for_status()
        body = res.json()
        segs = body.get("segments") or [{"start": 0, "end": 0, "text": body.get("text", "")}]
        return [{"start": float(s["start"]), "end": float(s["end"]), "text": s["text"].strip()} for s in segs if s.get("text", "").strip()]

    return run


def local_whisper(model: str, cache: Path) -> Transcriber:
    """faster-whisper on the K8 Plus's CPU. The model (about 0.5 GB for "small") downloads once into `cache`."""
    holder: dict = {}

    def run(audio: Path) -> list[dict]:
        if "m" not in holder:
            from faster_whisper import WhisperModel  # imported late: heavy, and tests don't need it

            holder["m"] = WhisperModel(model, device="cpu", compute_type="int8", download_root=str(cache))
        segments, _ = holder["m"].transcribe(str(audio), vad_filter=True)
        return [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segments if s.text.strip()]

    return run


def transcript_text(segments: list[dict]) -> str:
    """`[0.0–2.1] words` per line; empty when nobody speaks."""
    return "\n".join(f"[{s['start']:.1f}–{s['end']:.1f}] {s['text']}" for s in segments)


@dataclass
class Watched:
    duration: float
    frames: list[bytes]
    labels: list[str]  # "Frame at 4.5 s:" for each frame, so the model can place what it sees
    transcript: str  # transcript_text(...), or "" when there is no speech or no audio


def watch(path: Path, transcribe: Transcriber) -> Watched:
    info = media.video_info(path)
    times = media.sample_times(info["durationS"])
    frames = [media.frame_at(path, t) for t in times]
    transcript = ""
    if info["hasAudio"]:
        with tempfile.TemporaryDirectory() as tmp:
            try:
                transcript = transcript_text(transcribe(media.extract_audio(path, Path(tmp) / "audio.wav")))
            except Exception:  # noqa: BLE001 - the frames are still worth describing
                log.exception("transcription failed; describing from frames only")
                transcript = "(the transcript failed; describe from the frames)"
    return Watched(info["durationS"], frames, [f"Frame at {t:.1f} s:" for t in times], transcript)
