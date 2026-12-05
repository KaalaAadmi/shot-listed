# ShotListed worker

Claims jobs from the web app and runs them on the K8 Plus: ffmpeg, yt-dlp, Whisper and vision-model calls. It never
connects to Postgres; it talks to ShotListed's `/api/host/*` routes (with `HOST_TOKEN`) and to Immich (with its own API
key).

| Job | What it does |
| --- | --- |
| `describe-final` | Downloads your final cut from Immich, takes a frame every 1.5 s (max 16) and a Whisper transcript, and has the vision model describe it (`prompts/describe-reel.md`). |
| `ingest-inspiration` | yt-dlp downloads a shared reel to `DATA_DIR/inspirations/<id>.mp4`. |
| `analyse-inspiration` | Frames + transcript of that reel (or one you picked from Immich), then `prompts/inspiration-analysis.md`. |
| `check-take` | Technical checks on a take from Immich, then the vision model compares three frames with the Film it card. |
| `clip-pack` | Trims the plan's clips, uploads archived copies to Immich, and makes an album in shot order. |

Models: the AI box first (`LLM_BASE_URL`, `LLM_VISION_MODEL`), OpenRouter if it fails (`OPENROUTER_API_KEY`,
`OPENROUTER_VISION_MODEL`); `MODEL_ROUTE_VISION` pins one. Whisper: faster-whisper on the CPU (`WHISPER_MODEL`,
default `small`, downloaded into `DATA_DIR/models`), or an OpenAI-compatible transcription server (`WHISPER_URL`).

It runs as the `shotlisted-worker` container: see [`docs/HOMELAB.md`](../docs/HOMELAB.md) and
[`deploy/.env.example`](../deploy/.env.example) for every variable.

## Develop

```bash
uv sync
uv run pytest          # needs ffmpeg; the network is faked
SHOTLISTED_URL=http://localhost:3000 HOST_TOKEN=... IMMICH_URL=... IMMICH_API_KEY=... \
OPENROUTER_API_KEY=... DATA_DIR=./data uv run python -m pipeline.main
```
