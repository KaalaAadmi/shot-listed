import os
from dataclasses import dataclass, field
from pathlib import Path

from .models import Endpoint

OPENROUTER_URL = "https://openrouter.ai/api/v1"


def _get(name: str, default: str = "") -> str:
    return os.environ.get(name, "").strip() or default


def vision_endpoints() -> list[Endpoint]:
    """The same variables as the web app (deploy/.env): the AI box first, OpenRouter as the fallback."""
    route = _get("MODEL_ROUTE_VISION", "auto")
    max_tokens = int(_get("LLM_MAX_TOKENS", "8192"))
    local = (
        Endpoint("AI box", _get("LLM_BASE_URL"), _get("LLM_VISION_MODEL", "vision"), _get("LLM_API_KEY") or None, timeout=float(_get("LLM_TIMEOUT_SECONDS", "600")), max_tokens=max_tokens)
        if _get("LLM_BASE_URL")
        else None
    )
    cloud = (
        Endpoint(
            "OpenRouter",
            OPENROUTER_URL,
            _get("OPENROUTER_VISION_MODEL", "google/gemini-3.8-flash"),
            _get("OPENROUTER_API_KEY"),
            timeout=180,
            max_tokens=max_tokens,
            extra={"provider": {"require_parameters": True}},
            headers={"X-Title": "ShotListed"},
        )
        if _get("OPENROUTER_API_KEY")
        else None
    )
    chain = {"local": [local], "cloud": [cloud]}.get(route, [local, cloud])
    return [e for e in chain if e]


@dataclass(frozen=True)
class Config:
    app_url: str  # SHOTLISTED_URL: the web app, e.g. http://shotlisted-web:3000 on the compose network
    host_token: str
    immich_url: str
    immich_key: str  # an Immich API key of its own (asset.read, asset.download, asset.upload, album.create, album.update)
    data_dir: Path  # downloaded inspiration reels live here (a Docker volume)
    vision: list[Endpoint] = field(default_factory=list)
    cookies_file: str | None = None  # the burner account's Instagram cookies (Netscape format) for yt-dlp
    whisper_url: str | None = None  # an OpenAI-compatible /v1/audio/transcriptions server (the AI box); else Whisper runs here
    whisper_model: str = "small"
    poll_seconds: float = 5
    kan_sync_seconds: float = 30  # 0 turns the Kan sync off

    @classmethod
    def from_env(cls) -> "Config":
        def need(name: str) -> str:
            value = _get(name)
            if not value:
                raise SystemExit(f"{name} is not set (see deploy/.env.example)")
            return value

        vision = vision_endpoints()
        if not vision:
            raise SystemExit("No vision model: set LLM_BASE_URL (the AI box) or OPENROUTER_API_KEY")
        return cls(
            app_url=need("SHOTLISTED_URL").rstrip("/"),
            host_token=need("HOST_TOKEN"),
            immich_url=need("IMMICH_URL").rstrip("/"),
            immich_key=need("IMMICH_API_KEY"),
            data_dir=Path(_get("DATA_DIR", "/data")),
            vision=vision,
            cookies_file=_get("IG_COOKIES_FILE") or None,
            whisper_url=_get("WHISPER_URL") or None,
            whisper_model=_get("WHISPER_MODEL", "small"),
            kan_sync_seconds=float(_get("KAN_SYNC_SECONDS", "30")),
        )
