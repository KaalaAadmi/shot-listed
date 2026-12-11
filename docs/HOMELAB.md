# Running ShotListed on the homelab

Two containers on the K8 Plus, next to the rest of `~/homelab`:

| Container | What | Networks |
| --- | --- | --- |
| `shotlisted-web` | The Next.js app on port **3020** (Tailscale) and `http://shotlisted-web:3000` (tunnel, worker) | `db`, `homelab` |
| `shotlisted-worker` | Jobs: describing final cuts, downloading and analysing shared reels, checking takes, clip packs | `homelab` |

It uses the shared Postgres (`postgres:5432`, database `shotlisted`), Immich (its published port 2283), and models on the
AI box with OpenRouter as the fallback. Until the AI box is set up, leave `LLM_BASE_URL` empty and everything goes to
OpenRouter.

## 1. Database

In `~/homelab/docker/postgres/init/10-app-databases.sh`, add a line to `APPS`:

```bash
  "shotlisted shotlisted SHOTLISTED_DB_PASSWORD -"
```

Add `SHOTLISTED_DB_PASSWORD=<openssl rand -hex 24>` to `docker/postgres/.env`, then:

```bash
cd ~/homelab/docker/postgres && docker compose up -d
docker exec postgres bash /docker-entrypoint-initdb.d/10-app-databases.sh
```

The same password goes in ShotListed's `.env` as `DB_PASSWORD`. Tables are created when the web app first starts.

## 2. Immich API key

Immich → Account settings → API keys → **New API key**, named `shotlisted`, with these permissions:
`asset.read`, `asset.view`, `asset.download`, `asset.upload`, `album.create`, `album.read`, `user.read`, `server.about`.
(If the screen doesn't offer a permission by that name in your version, pick the closest; Settings in ShotListed shows
whether the key works.)

Optional: make an album such as "ShotListed library" and put its ID (from the album's URL) in `IMMICH_LIBRARY_ALBUM_ID`
if you'd rather the planner only looks there instead of your whole timeline.

## 3. Images

The GitHub Action (`.github/workflows/images.yml`) tests and builds both images on every push to `master` and pushes
them to `ghcr.io/kaalaadmi/shot-listed-web` and `-worker`. Once:

1. In the repo: Settings → Secrets and variables → Actions → **Variables** → `CLERK_PUBLISHABLE_KEY` = your `pk_…` key
   (it's public by design; it is baked into the browser bundle).
2. The repo is private, so the box needs to log in to pull: make a GitHub token with `read:packages` and run
   `echo <token> | docker login ghcr.io -u KaalaAadmi --password-stdin` on the K8 Plus.

Or build on the box instead (from a clone of this repo):

```bash
docker build -f web/Dockerfile -t ghcr.io/kaalaadmi/shot-listed-web:latest --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_... .
docker build -f pipeline/Dockerfile -t ghcr.io/kaalaadmi/shot-listed-worker:latest .
```

## 4. Start it

```bash
mkdir -p ~/homelab/docker/shotlisted ~/volumes/shotlisted
cp deploy/compose.yaml deploy/.env.example ~/homelab/docker/shotlisted/
cd ~/homelab/docker/shotlisted && cp .env.example .env && chmod 600 .env   # fill it in
docker compose up -d && docker compose logs -f
```

Fill in `.env` (every line has a note): `DB_PASSWORD`, `IMMICH_API_KEY`, the Clerk keys and `OWNER_USER_ID`,
`SHORTCUT_TOKEN` and `HOST_TOKEN` (`openssl rand -hex 32` each), `OPENROUTER_API_KEY`.

The worker downloads the Whisper `small` model (about 0.5 GB) into `~/volumes/shotlisted/models` the first time it
transcribes something.

## 5. Reaching it

**You, over Tailscale.** `http://k8plus:3020` works, but give it HTTPS so Clerk's cookies and Safari's video player
behave: `sudo tailscale serve --bg --https=443 http://localhost:3020` gives `https://k8plus.<tailnet>.ts.net`. Set
`APP_URL` to that. A Clerk *development* instance is the simplest fit for a private tailnet address; a *production*
instance needs a domain you own (the Cloudflare one below).

**The iOS Shortcut, through the Cloudflare Tunnel.** In the Cloudflare dashboard, add a public hostname (for example
`shotlisted.<your domain>`) → `http://shotlisted-web:3000`. That makes the whole app reachable from the internet (pages
still need your Clerk sign-in, API routes check their callers), so narrow it to what the Shortcut needs: Security →
WAF → Custom rules → **Block** when *Hostname equals `shotlisted.<your domain>`* and NOT (*URI Path equals
`/api/inspirations`* and *Request Method equals `POST`*). Point the Shortcut at
`https://shotlisted.<your domain>/api/inspirations` (README → Share a reel).

## 6. Instagram cookies (optional)

Log in to the burner account in a browser, export cookies in Netscape format, save them as
`~/volumes/shotlisted/ig-cookies.txt` (`chmod 600`), and set `IG_COOKIES_FILE=/data/ig-cookies.txt`. Never use your
main account. A home connection is challenged far less than a data centre; if a download still fails, the Inbox card
offers **Pick the video from Immich**.

## 7. First run

1. **Settings** shows Immich connected (with its version), the AI box "Not set up yet", OpenRouter "Key set".
2. **Library** shows your Immich timeline; search "gym mirror" and check the results make sense.
3. **Captions → Choose your final cut**, pick a short reel, write captions. The steps tick through; "Written by" says
   OpenRouter.
4. Share a reel from Instagram with the Shortcut; the Inbox card downloads, watches and scores it.
5. **Make** it, check that the plan places some of your clips, then **Make the clip pack** and open the album in Immich.
   The copies are archived, so they don't show in your timeline or in later plans.

Logs: `docker compose logs -f shotlisted-web shotlisted-worker` (Dozzle shows them too).

## 8. When the AI box is running

Anything that speaks the OpenAI chat API works. Two ways:

**Directly** (llama.cpp via llama-swap on the box): define two models named `writer` (a strong text model) and `vision`
(a vision model with its `--mmproj` projector, for example Qwen3-VL), then set
`LLM_BASE_URL=http://<ai-box tailscale name>:8080/v1`. Keep `MODEL_ROUTE_*=auto` so OpenRouter covers the box being off.

**Through LiteLLM** (the homelab's model gateway): give ShotListed its own two roles rather than borrowing YETI's.
YETI's roles have short timeouts (`yeti-vision` gives up after 120 s), LiteLLM retries them, and `yeti-writer` falls back
to free cloud tiers. Scoring one reel sends six or more calls carrying ~10k-token prompts with frames; while the box works
through them the rest queue, and a 120 s gateway timeout kills them before they start (llama-swap logs those as 499 with
0 tokens). Both roles use the same model, so the box never has to swap models halfway through a reel:

```yaml
  # ShotListed: long timeouts, no retries and no fallbacks here (ShotListed falls back to OpenRouter itself)
  - model_name: shotlisted-writer
    litellm_params:
      model: openai/qwen4-35b-a3b
      api_base: http://<ai-box>:8080/v1
      api_key: none
      timeout: 900
      num_retries: 0
      extra_body:
        chat_template_kwargs: {enable_thinking: false}
  - model_name: shotlisted-vision
    litellm_params:
      model: openai/qwen4-35b-a3b
      api_base: http://<ai-box>:8080/v1
      api_key: none
      timeout: 900
      num_retries: 0
      extra_body:
        chat_template_kwargs: {enable_thinking: false}
```

```
LLM_BASE_URL=http://litellm:4000/v1
LLM_API_KEY=<LiteLLM virtual key allowed shotlisted-writer and shotlisted-vision>
LLM_WRITER_MODEL=shotlisted-writer
LLM_VISION_MODEL=shotlisted-vision
LLM_CONCURRENCY=1        # calls in flight to the box at once; match llama-server's --parallel
LLM_TIMEOUT_SECONDS=600  # per call, counted once it leaves ShotListed's queue; keep it under LiteLLM's timeout
```

ShotListed queues its own calls (`LLM_CONCURRENCY`), so none of them sits waiting inside the gateway. If llama-server
runs with `--parallel 2` (and a context big enough for two ~12k-token prompts per slot), set `LLM_CONCURRENCY=2`.

Don't map these roles to a free Gemini tier: your frames, transcripts and captions would be used for training. Keep the
OpenRouter fallback in ShotListed (not in LiteLLM) so "Written by" stays honest.

**Whisper on the box:** run an OpenAI-compatible transcription server there (speaches, or whisper.cpp's server) and set
`WHISPER_URL=http://<ai-box>:8000/v1`; the K8 Plus then only pulls frames.

Once the box has been reliable for a while, `MODEL_ROUTE_WRITER=local` and `MODEL_ROUTE_VISION=local` keep everything
at home.

## 9. Moving to Dublin

Nothing in ShotListed is tied to the location. If Immich moves to the MS-S1 Max, change `IMMICH_URL` and
`IMMICH_PUBLIC_URL` to its Tailscale name (port 2283) and restart. The `shotlisted` database moves with the shared
Postgres (`backup.sh` → restore); `~/volumes/shotlisted` holds the downloaded reels.

## 10. What didn't move

This starts with an empty database. The old MongoDB Atlas data and R2 files aren't copied; for a few test items it's
quicker to redo them. Your photos and videos are already in Immich. The `r2-storage` (BucketList) repo stays as it is
for the storage app; ShotListed no longer uses it.
