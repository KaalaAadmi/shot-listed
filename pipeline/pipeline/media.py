"""Reading videos with ffprobe and ffmpeg. No network."""

import json
import subprocess
from pathlib import Path

FRAME_POINTS = (0.1, 0.5, 0.9)  # where in a take the checker's frames come from


def orientation(width: int, height: int) -> str:
    return "square" if width == height else "horizontal" if width > height else "vertical"


def _run(args: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(args, check=True, capture_output=True, **kw)


def probe(path: Path) -> dict:
    out = _run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)]).stdout
    return json.loads(out)


def _rotation(stream: dict) -> int:
    for side in stream.get("side_data_list", []):
        if "rotation" in side:
            return int(side["rotation"])
    return int(stream.get("tags", {}).get("rotate", 0))


def video_info(path: Path) -> dict:
    info = probe(path)
    stream = next(s for s in info["streams"] if s["codec_type"] == "video")
    width, height = int(stream["width"]), int(stream["height"])
    if abs(_rotation(stream)) % 180 == 90:
        width, height = height, width
    return {
        "width": width,
        "height": height,
        "durationS": round(float(info["format"]["duration"]), 3),
        "codec": stream.get("codec_name"),
        "hasAudio": any(s["codec_type"] == "audio" for s in info["streams"]),
    }


def frame_at(path: Path, seconds: float, longest: int = 768) -> bytes:
    """One JPEG frame (ffmpeg applies the rotation)."""
    cmd = [
        "ffmpeg", "-v", "error", "-ss", f"{seconds:.3f}", "-i", str(path), "-frames:v", "1",
        "-vf", f"scale={longest}:{longest}:force_original_aspect_ratio=decrease", "-f", "image2pipe", "-c:v", "mjpeg", "-",
    ]  # fmt: skip
    data = _run(cmd).stdout
    if not data:
        raise RuntimeError(f"ffmpeg returned no frame at {seconds:.1f} s")
    return data


def frames(path: Path, duration: float, longest: int = 768) -> list[bytes]:
    """JPEG frames at 10%, 50% and 90%."""
    return [frame_at(path, duration * p, longest) for p in FRAME_POINTS]


def sample_times(duration: float, every: float = 1.5, most: int = 16) -> list[float]:
    """When to take frames so a model can follow a reel: every `every` seconds, at most `most`, never the very last frame."""
    if duration <= 0:
        return [0.0]
    n = max(1, min(most, int(duration / every) + 1))
    step = duration / n
    return [round(step * (i + 0.5), 2) for i in range(n)]


def extract_audio(path: Path, dest: Path) -> Path:
    """16 kHz mono WAV, what Whisper wants."""
    _run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", str(dest)])
    return dest
