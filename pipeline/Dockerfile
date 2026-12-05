# ShotListed worker: ffmpeg, yt-dlp, faster-whisper and the job loop. Build from the repo root (it needs ../prompts):
#   docker build -f pipeline/Dockerfile -t shot-listed-worker .

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/opt/venv PATH=/opt/venv/bin:$PATH PYTHONUNBUFFERED=1
WORKDIR /app/pipeline
COPY pipeline/pyproject.toml pipeline/uv.lock ./
RUN uv sync --frozen --no-dev
# prompts.py reads /app/prompts (two levels above the package).
COPY prompts /app/prompts
COPY pipeline/pipeline ./pipeline
RUN useradd --create-home --uid 1000 app && mkdir -p /data && chown app /data
USER app
VOLUME /data
CMD ["python", "-m", "pipeline.main"]
