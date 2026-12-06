"""HTTP clients for the two services the worker talks to: ShotListed's /api/host routes and Immich."""

from datetime import datetime, timezone
from pathlib import Path

import httpx


class NotFound(Exception):
    """The item or file is gone (deleted since the job was queued). The job has nothing left to do."""


def _check(res: httpx.Response) -> httpx.Response:
    if res.status_code == 404:
        raise NotFound(res.text)
    res.raise_for_status()
    return res


class HostApi:
    """ShotListed's /api/host/* routes. The worker never connects to Postgres."""

    def __init__(self, base: str, token: str, client: httpx.Client | None = None):
        self.base = base
        self.http = client or httpx.Client(timeout=30)
        self.headers = {"X-Reel-Token": token}

    def _call(self, method: str, path: str, **kw) -> httpx.Response:
        return _check(self.http.request(method, f"{self.base}/api/host{path}", headers=self.headers, **kw))

    def claim(self) -> dict | None:
        res = self._call("POST", "/jobs/claim")
        return None if res.status_code == 204 else res.json()["job"]

    def heartbeat(self, job_id: str) -> bool:
        try:
            self._call("POST", f"/jobs/{job_id}/heartbeat")
            return True
        except httpx.HTTPStatusError as err:
            if err.response.status_code == 409:
                return False
            raise

    def complete(self, job_id: str) -> None:
        self._call("POST", f"/jobs/{job_id}/complete")

    def fail(self, job_id: str, error: str) -> None:
        self._call("POST", f"/jobs/{job_id}/fail", json={"error": error[:2000]})

    def event(self, run_id: str | None, step: str, status: str, summary: str | None = None, error: str | None = None) -> None:
        """Moves a progress bar. Best effort: a lost event must not fail the job."""
        if not run_id:
            return
        body = {"step": step, "status": status, **({"summary": summary} if summary else {}), **({"error": error[:300]} if error else {})}
        try:
            self._call("POST", f"/runs/{run_id}/events", json=body)
        except httpx.HTTPError:
            pass

    def kan_sync(self) -> dict | None:
        """Keeps the Board and the Kan board in step (the web app does the work). None when Kan isn't set up."""
        res = self._call("POST", "/kan/sync", timeout=300)
        return None if res.status_code == 204 else res.json()

    # Final cuts (Captions screen)

    def final(self, final_id: str) -> dict:
        return self._call("GET", f"/finals/{final_id}").json()

    def final_step(self, final_id: str, step: str, status: str, error: str | None = None) -> None:
        self._call("POST", f"/finals/{final_id}/steps", json={"step": step, "status": status, **({"error": error[:2000]} if error else {})})

    def described(self, final_id: str, description: dict, prompt: str) -> None:
        # The web app may go straight on to write captions in the background; it answers first.
        self._call("POST", f"/finals/{final_id}/described", json={"description": description, "prompt": prompt})

    # Shared reels

    def inspiration(self, inspiration_id: str) -> dict:
        return self._call("GET", f"/inspirations/{inspiration_id}").json()

    def ingested(self, inspiration_id: str, video_file: str, meta: dict) -> None:
        self._call("POST", f"/inspirations/{inspiration_id}/ingested", json={"videoFile": video_file, "meta": meta})

    def analysed(self, inspiration_id: str, result: dict) -> None:
        # The web app scores the reel before it answers, which grades clips and calls the writer.
        self._call("POST", f"/inspirations/{inspiration_id}/analysed", json=result, timeout=600)

    # Plans

    def shot(self, plan_id: str, shot_id: str) -> dict:
        return self._call("GET", f"/plans/{plan_id}/shots/{shot_id}").json()

    def take_result(self, plan_id: str, result: dict) -> None:
        self._call("POST", f"/plans/{plan_id}/takes", json=result)

    def pack(self, plan_id: str) -> dict:
        return self._call("GET", f"/plans/{plan_id}/pack").json()

    def pack_done(self, plan_id: str, album_id: str) -> None:
        self._call("POST", f"/plans/{plan_id}/pack", json={"albumId": album_id})


class Immich:
    """Immich (v3) with the worker's own API key."""

    def __init__(self, base: str, key: str, client: httpx.Client | None = None):
        self.base = base
        self.http = client or httpx.Client(timeout=60)
        self.headers = {"x-api-key": key, "Accept": "application/json"}

    def _call(self, method: str, path: str, **kw) -> httpx.Response:
        return _check(self.http.request(method, f"{self.base}/api{path}", headers=self.headers, **kw))

    def download(self, asset_id: str, dest: Path) -> Path:
        """Saves the original file."""
        with self.http.stream("GET", f"{self.base}/api/assets/{asset_id}/original", headers=self.headers, timeout=600) as res:
            _check(res)
            with dest.open("wb") as out:
                for chunk in res.iter_bytes(1 << 20):
                    out.write(chunk)
        return dest

    def upload(self, path: Path, taken_at: datetime | None = None, archive: bool = True) -> str:
        """Adds a file and returns its asset ID (an existing ID if Immich already has these bytes).
        Archived by default, so clip-pack copies stay out of your timeline and out of plans."""
        at = (taken_at or datetime.now(timezone.utc)).isoformat()
        data = {"fileCreatedAt": at, "fileModifiedAt": at, "filename": path.name}
        if archive:
            data["visibility"] = "archive"
        with path.open("rb") as f:
            res = self.http.post(f"{self.base}/api/assets", headers=self.headers, data=data, files={"assetData": (path.name, f)}, timeout=600)
        if res.status_code == 400 and archive:
            return self.upload(path, taken_at, archive=False)  # a server that doesn't take `visibility` on upload
        return _check(res).json()["id"]

    def create_album(self, name: str, description: str, asset_ids: list[str]) -> str:
        res = self._call("POST", "/albums", json={"albumName": name, "description": description, "assetIds": asset_ids})
        return res.json()["id"]
