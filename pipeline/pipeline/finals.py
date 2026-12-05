"""Job `describe-final`: frames and a transcript of your exported reel, then the vision model describes it
(prompts/describe-reel.md). The web app checks the reply and writes the captions."""

import tempfile
from pathlib import Path

from .clients import HostApi, Immich
from .models import Vision
from .prompts import render
from .watch import Transcriber, watch


def describe_final(job: dict, api: HostApi, immich: Immich, vision: Vision, transcribe: Transcriber) -> None:
    final_id = job["payload"]["finalId"]
    ctx = api.final(final_id)
    api.final_step(final_id, "watch", "running")
    with tempfile.TemporaryDirectory() as tmp:
        seen = watch(immich.download(ctx["assetId"], Path(tmp) / "reel"), transcribe)
    api.final_step(final_id, "watch", "done")
    api.final_step(final_id, "describe", "running")
    prompt = render(
        "describe-reel",
        {"notes": ctx["notes"], "duration": f"{seen.duration:.1f}", "transcript": seen.transcript or "(no speech)"},
    )
    description = vision.ask(prompt, seen.frames, seen.labels)
    api.described(final_id, description, prompt["prompt"])
