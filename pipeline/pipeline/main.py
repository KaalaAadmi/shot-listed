"""The worker's loop: claim a job, run it while a thread keeps the lease alive, report the outcome."""

import logging
import threading
from collections.abc import Callable

from .clients import HostApi, Immich, NotFound
from .config import Config
from .finals import describe_final
from .inspirations import analyse_inspiration, ingest_inspiration
from .models import Llm, Vision
from .takes import check_take, clip_pack
from .watch import Transcriber, local_whisper, remote_whisper

log = logging.getLogger("pipeline")
HEARTBEAT_SECONDS = 60


def handlers(api: HostApi, immich: Immich, vision: Vision, transcribe: Transcriber, cfg: Config) -> dict[str, Callable[[dict], None]]:
    """One entry per job type this worker can run (JobType in web/src/lib/types.ts)."""
    return {
        "describe-final": lambda job: describe_final(job, api, immich, vision, transcribe),
        "ingest-inspiration": lambda job: ingest_inspiration(job, api, cfg.data_dir, cfg.cookies_file),
        "analyse-inspiration": lambda job: analyse_inspiration(job, api, immich, vision, transcribe, cfg.data_dir),
        "check-take": lambda job: check_take(job, api, immich, vision),
        "clip-pack": lambda job: clip_pack(job, api, immich),
    }


def run_job(job: dict, api: HostApi, table: dict[str, Callable[[dict], None]], beat: float = HEARTBEAT_SECONDS) -> None:
    stop = threading.Event()

    def keep_alive() -> None:
        while not stop.wait(beat):
            try:
                if not api.heartbeat(job["id"]):
                    log.warning("job %s was handed on; finishing anyway", job["id"])
                    return
            except Exception:
                log.exception("heartbeat failed")

    threading.Thread(target=keep_alive, daemon=True).start()
    log.info("start %s %s (attempt %s)", job["type"], job["id"], job.get("attempts", 1))
    try:
        handler = table.get(job["type"])
        if not handler:
            raise RuntimeError(f"this worker can't run {job['type']} jobs")
        handler(job)
        api.complete(job["id"])
        log.info("done %s %s", job["type"], job["id"])
    except NotFound:
        api.complete(job["id"])  # what the job was about is gone
    except Exception as err:  # noqa: BLE001 - any failure goes back to the queue
        log.exception("failed %s %s", job["type"], job["id"])
        api.fail(job["id"], f"{type(err).__name__}: {err}")
    finally:
        stop.set()


def kan_loop(api: HostApi, every: float, stop: threading.Event | None = None) -> None:
    """Asks the web app to sync the Kan board every `every` seconds. Stops for good when Kan isn't set up."""
    stop = stop or threading.Event()
    failing = False
    while not stop.wait(every):
        try:
            status = api.kan_sync()
        except Exception as err:  # noqa: BLE001 - a missed sync is retried next time
            if not failing:
                log.warning("Kan sync request failed: %s", err)
            failing = True
            continue
        if status is None:
            log.info("Kan isn't set up (no KAN_API_KEY in the web app); not syncing")
            return
        if not status.get("ok") and not failing:
            log.warning("Kan sync failed: %s", status.get("error"))
        elif status.get("changes"):
            log.info("Kan sync: %s change(s)", status["changes"])
        failing = not status.get("ok")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    # httpx logs every request at INFO, which is a line per claim every 5 seconds; keep warnings only.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    cfg = Config.from_env()
    api = HostApi(cfg.app_url, cfg.host_token)
    transcribe = remote_whisper(cfg.whisper_url) if cfg.whisper_url else local_whisper(cfg.whisper_model, cfg.data_dir / "models")
    vision = Llm(cfg.vision)
    log.info("models: %s", " then ".join(f"{e.name} ({e.model})" for e in cfg.vision))
    table = handlers(api, Immich(cfg.immich_url, cfg.immich_key), vision, transcribe, cfg)
    if cfg.kan_sync_seconds > 0:
        threading.Thread(target=kan_loop, args=(HostApi(cfg.app_url, cfg.host_token), cfg.kan_sync_seconds), daemon=True).start()
    idle = threading.Event()
    while True:
        try:
            job = api.claim()
        except Exception:
            log.exception("could not reach ShotListed")
            job = None
        if job:
            run_job(job, api, table)
        else:
            idle.wait(cfg.poll_seconds)


if __name__ == "__main__":
    main()
