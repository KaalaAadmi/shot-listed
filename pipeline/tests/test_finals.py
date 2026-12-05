"""describe-final and the frame/transcript helpers, on a generated video."""

import subprocess
from pathlib import Path

import httpx

from pipeline import media
from pipeline.finals import describe_final
from pipeline.watch import remote_whisper, transcript_text, watch


def make_video(path: Path, seconds: float, audio: bool = True) -> Path:
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=gray:s=360x640:d={seconds}:r=30"]
    if audio:
        cmd += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-shortest"]
    subprocess.run([*cmd, "-pix_fmt", "yuv420p", str(path)], check=True)
    return path


def test_sample_times_spread_through_the_reel_and_cap_at_16():
    assert media.sample_times(3) == [0.5, 1.5, 2.5]
    long = media.sample_times(60)
    assert len(long) == 16 and long[0] > 0 and long[-1] < 60
    assert media.sample_times(0) == [0.0]


def test_transcript_text_has_timestamps():
    assert transcript_text([{"start": 0, "end": 2.04, "text": "hi"}]) == "[0.0–2.0] hi"
    assert transcript_text([]) == ""


def test_watch_skips_whisper_when_there_is_no_audio(tmp_path):
    called = []
    seen = watch(make_video(tmp_path / "silent.mp4", 2, audio=False), lambda a: called.append(a) or [])
    assert not called and seen.transcript == "" and len(seen.frames) == 2


def test_watch_keeps_the_frames_when_whisper_fails(tmp_path):
    def broken(_audio):
        raise RuntimeError("no model")

    seen = watch(make_video(tmp_path / "v.mp4", 2), broken)
    assert "transcript failed" in seen.transcript and len(seen.frames) == 2


def test_remote_whisper_reads_verbose_json(tmp_path):
    audio = tmp_path / "a.wav"
    audio.write_bytes(b"RIFF")

    def handler(req: httpx.Request) -> httpx.Response:
        assert str(req.url) == "http://ai-box:8000/v1/audio/transcriptions"
        return httpx.Response(200, json={"text": "hi there", "segments": [{"start": 0.0, "end": 1.0, "text": " hi there "}]})

    run = remote_whisper("http://ai-box:8000/v1/", http=httpx.Client(transport=httpx.MockTransport(handler)))
    assert run(audio) == [{"start": 0.0, "end": 1.0, "text": "hi there"}]


class FakeApi:
    def __init__(self):
        self.steps, self.result = [], None

    def final(self, _id):
        return {"assetId": "asset-1", "notes": "CTA keyword: WINTER", "title": "IMG_1"}

    def final_step(self, _id, step, status, error=None):
        self.steps.append((step, status))

    def described(self, _id, description, prompt):
        self.result = (description, prompt)


class FakeImmich:
    def __init__(self, src):
        self.src = src

    def download(self, asset_id, dest):
        assert asset_id == "asset-1"
        dest.write_bytes(self.src.read_bytes())
        return dest


class FakeVision:
    def ask(self, prompt, images, labels=None):
        self.prompt, self.images, self.labels = prompt, images, labels
        return {"title": "Winter"}


def test_describe_final_reports_steps_and_sends_frames_with_the_transcript(tmp_path):
    api, vision = FakeApi(), FakeVision()
    src = make_video(tmp_path / "reel.mp4", 3)
    describe_final({"payload": {"finalId": "f1"}}, api, FakeImmich(src), vision, lambda a: [{"start": 0, "end": 1, "text": "Nobody warned me"}])
    assert api.steps == [("watch", "running"), ("watch", "done"), ("describe", "running")]
    assert api.result == ({"title": "Winter"}, "describe-reel@2")
    assert "WINTER" in vision.prompt["user"] and "Nobody warned me" in vision.prompt["user"] and "3.0 seconds" in vision.prompt["user"]
    assert vision.labels == ["Frame at 0.5 s:", "Frame at 1.5 s:", "Frame at 2.5 s:"]
    assert all(img[:2] == b"\xff\xd8" for img in vision.images)
