"""analyse-inspiration with fakes for the network; meta and stats text on their own."""

import subprocess
from pathlib import Path

from pipeline import inspirations
from pipeline.inspirations import analyse_inspiration, meta_of, stats_text


def test_meta_of_keeps_unknown_counts_as_none():
    meta = meta_of({"uploader": "gymguy", "description": "leg day", "view_count": 1200, "like_count": None, "duration": 14.2, "track": "Original audio - gymguy"})
    assert meta["creator"] == "gymguy"
    assert (meta["views"], meta["likes"], meta["comments"]) == (1200, None, None)
    assert meta["audio"] == {"title": "Original audio - gymguy", "isOriginal": True}
    assert meta_of({})["audio"] == {"title": "unknown", "isOriginal": None}


def test_stats_text_matches_the_web_app():
    meta = {"views": 120000, "likes": 8100, "comments": None}
    assert stats_text(meta) == "Views 120,000 · Likes 8,100 · Comments unknown · Shares unknown"
    assert stats_text(None) == ""


class FakeApi:
    def __init__(self, row):
        self.row, self.events, self.result, self.ingested_with = row, [], None, None

    def inspiration(self, _id):
        return self.row

    def event(self, run, step, status, **kw):
        self.events.append((run, step, status))

    def analysed(self, _id, result):
        self.result = result


class FakeImmich:
    def __init__(self, src):
        self.src = src

    def download(self, _id, dest):
        dest.write_bytes(self.src.read_bytes())
        return dest


class FakeVision:
    def ask(self, prompt, images, labels=None):
        self.prompt, self.images, self.labels = prompt, images, labels
        return {"concept": {}}


def make_video(path: Path, seconds: float = 4) -> Path:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=gray:s=360x640:d={seconds}:r=30",
         "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-shortest", "-pix_fmt", "yuv420p", str(path)],
        check=True,
    )  # fmt: skip
    return path


def fake_whisper(audio):
    assert audio.suffix == ".wav"
    return [{"start": 0.0, "end": 1.5, "text": "Nobody warned me"}]


ROW = {"url": "", "note": "love the hook", "meta": meta_of({"description": "caption text"}), "runId": "r1"}


def test_analyse_a_downloaded_reel_from_frames_and_transcript(tmp_path):
    (tmp_path / "inspirations").mkdir()
    make_video(tmp_path / "inspirations" / "i1.mp4")
    api, vision = FakeApi({**ROW, "videoFile": "inspirations/i1.mp4", "immichAssetId": None}), FakeVision()
    analyse_inspiration({"runId": "r1", "payload": {"inspirationId": "i1"}}, api, FakeImmich(None), vision, fake_whisper, tmp_path)
    assert api.result == {"concept": {}}
    assert api.events == [("r1", "Watching", "running")]
    user = vision.prompt["user"]
    assert "caption text" in user and "love the hook" in user and "Nobody warned me" in user and "4.0 seconds" in user
    assert vision.prompt["prompt"] == "inspiration-analysis@3"
    assert len(vision.images) == 3 and vision.labels[0] == "Frame at 0.7 s:"


def test_analyse_a_reel_picked_from_immich(tmp_path):
    src = make_video(tmp_path / "src.mp4", seconds=2)
    api, vision = FakeApi({**ROW, "videoFile": None, "immichAssetId": "asset-1"}), FakeVision()
    analyse_inspiration({"runId": "r1", "payload": {"inspirationId": "i1"}}, api, FakeImmich(src), vision, fake_whisper, tmp_path)
    assert api.result == {"concept": {}}


def test_a_downloaded_reel_that_is_gone_fails_with_a_clear_reason(tmp_path):
    import pytest

    api = FakeApi({**ROW, "videoFile": "inspirations/gone.mp4", "immichAssetId": None})
    with pytest.raises(RuntimeError, match="gone from the K8 Plus"):
        analyse_inspiration({"runId": "r1", "payload": {"inspirationId": "i1"}}, api, FakeImmich(None), FakeVision(), fake_whisper, tmp_path)
    assert api.events[-1] == ("r1", "Watching", "failed")


def test_ingest_saves_the_reel_under_the_data_dir(tmp_path, monkeypatch):
    src = make_video(tmp_path / "dl.mp4", seconds=1)

    def fake_download(url, folder, cookies):
        dest = folder / "reel.mp4"
        dest.write_bytes(src.read_bytes())
        return dest, {"uploader": "gymguy", "duration": 1}

    monkeypatch.setattr(inspirations, "download", fake_download)
    calls = {}

    class Api(FakeApi):
        def ingested(self, _id, video_file, meta):
            calls["args"] = (video_file, meta["creator"])

    data = tmp_path / "data"
    inspirations.ingest_inspiration({"runId": "r1", "payload": {"inspirationId": "i9"}}, Api({**ROW, "url": "https://instagram.com/reel/x"}), data, None)
    assert calls["args"] == ("inspirations/i9.mp4", "gymguy")
    assert (data / "inspirations" / "i9.mp4").read_bytes() == src.read_bytes()
