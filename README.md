# ShotListed

Turns saved Instagram reels into plans you can shoot and edit, using your own photos and videos.
It runs entirely on the homelab: the web app and the worker in Docker on the K8 Plus, your photos
and videos in **Immich**, data in the shared **PostgreSQL**, and models on the **AI box** with
OpenRouter as the fallback.

- **Library:** your Immich timeline (or one album). Immich backs up from your phone, makes the
  thumbnails, transcodes and searches; ShotListed browses it, searches it in plain words with
  Immich's smart search, and remembers what you told it never to use in plans.
- **Captions from your final cut:** pick the reel you exported from Edits (your phone backs it up
  to Immich). The worker pulls a frame every 1.5 s and a Whisper transcript, the vision model
  describes it, you check the description, and your v3.0 Social Media Manager prompt writes three
  caption options with keywords, hashtags, a recommended pick and a review.
- **Inbox, Ideas, Plans, Shoot, Board:** a shared reel or your own idea becomes a Reel Plan (hooks,
  shots matched to your Immich clips or Pexels stock, Film it cards, audio, edit notes) you can
  change by chat and undo. Pick takes from Immich for Film it cards (the worker checks them), make a
  clip pack (an Immich album of trimmed, numbered clips), move the plan across the Board, link the
  final cut so captions know the plan, and mark it Posted with its numbers.

```
web/        Next.js 16 app: Inbox, Ideas, Plans, Shoot, Board, Library, Captions, Settings, API
web/drizzle Postgres migrations (applied when the app starts)
pipeline/   The worker: claims jobs from the web app; ffmpeg, yt-dlp, Whisper, vision model calls
prompts/    Every model prompt, its output schema and test cases (README inside)
deploy/     compose.yaml and .env.example for the homelab
docs/       PRD, TRD, APP_FLOW, DATABASE_SCHEMA, IMPLEMENTATION_PLAN, HOMELAB
```

## How it fits together

```
iPhone ──backup──▶ Immich ◀──────── API key (server-side only) ────────┐
   │                                                                    │
   │ Share sheet (Cloudflare Tunnel, token)        Tailscale (you)      │
   ▼                                                  ▼                 │
shotlisted-web (Next.js, :3020) ── Postgres "shotlisted" on the shared Postgres
   ▲   │ jobs: describe-final, ingest/analyse-inspiration, check-take, clip-pack
   │   ▼
shotlisted-worker (ffmpeg, yt-dlp, Whisper) ── frames + transcript ──▶ AI box (OpenAI-compatible)
                                                                     └─▶ OpenRouter if the box fails
```

- **The browser never talks to Immich.** Thumbnails, previews and video stream through
  `/api/media/assets/{id}/{thumbnail|preview|video|original}` with your Clerk session; Range
  requests pass through so videos seek.
- **The worker never talks to Postgres.** It claims jobs through `/api/host/*` with `HOST_TOKEN`;
  the queue uses `FOR UPDATE SKIP LOCKED`, a 10-minute lease and 3 attempts.
- **Models:** two roles, *writer* (captions, plans, chats, scores) and *vision* (describing reels,
  grading clips, checking takes). Each tries the AI box first and OpenRouter second; set
  `MODEL_ROUTE_WRITER` / `MODEL_ROUTE_VISION` to `local` or `cloud` to pin one. Settings shows
  what is connected, and the Captions screen says which model wrote each round.

Setting it up on the K8 Plus: **[docs/HOMELAB.md](docs/HOMELAB.md)**. The Board can also live in your
self-hosted Kan, synced both ways: **[docs/KAN.md](docs/KAN.md)**.

## Captions from your final cut

1. **Captions → Choose your final cut** opens your Immich videos, newest first (with smart search,
   and **Upload a file** for one your phone hasn't backed up yet). Add notes if you like (comment
   keyword, location, what you want people to do).
2. The steps run in the background and show live: **Frames and transcript** and **Describe** on the
   worker, then **Check the description** (yours, unless you turned it off) and **Write captions**.
   A failed step shows its error and **Retry from here**.
3. You get, following your Social Media Manager prompt (v3.0): a **description** (summary, the hook,
   shot-by-shot beats, on-screen text and speech verbatim, setting and mood), a **review**, **three
   caption options** each with 3–5 hashtags and one **Recommended**, and the **keywords woven in**.
4. Edit in place, check the Instagram preview, then **Copy caption**: line breaks are kept, blank
   lines hold an invisible character (U+2800) because Instagram drops empty ones.
5. **New captions** writes a fresh round, optionally with direction ("drier", "lean into the anime
   angle"), reusing the description.

The model sees frames and a transcript, not the video with sound, so it can't name the music; put
it in your notes if it matters. Deleting a final cut forgets its captions; the video stays in Immich.

Settings → **Caption voice** holds your Social Media Manager prompt, your Content history and your
Creator profile, each with **Restore default**, plus where hashtags go.

## Share a reel from Instagram

The Shortcut sends the link to ShotListed through the Cloudflare Tunnel; the worker downloads the
reel to the K8 Plus, describes it from frames and a transcript, and a score and verdict (Make now,
Make with a twist, Skip) land in the **Inbox**. The score's clip coverage comes from the clip grader
looking at what Immich's smart search finds for each beat.

**Build the Shortcut once** (Shortcuts app → + → name it "ShotListed"):

1. Tap ⓘ → turn on **Show in Share Sheet** → Share Sheet Types: **URLs** only.
2. Add **Ask for Input** (Text, prompt "Note (optional)").
3. Add **Get Contents of URL**: URL `https://<shotlisted public hostname>/api/inspirations`,
   Method **POST**, Headers `X-Reel-Token` = your `SHORTCUT_TOKEN` and `Content-Type` =
   `application/json`, Request Body **JSON** with `url` = *Shortcut Input*, `note` = *Provided Input*.
4. Add **Show Notification** "Sent".

Then in Instagram: Share → More → **ShotListed**. Set `NTFY_TOPIC` to get a phone notification when
the verdict is in.

**Download problems:** the worker uses the burner account's cookies (`IG_COOKIES_FILE`). Instagram
is far less suspicious of a home connection than of a data centre, but if it still refuses, save the
reel to your phone and use **Pick the video from Immich** on the Inbox card.

## API

| Route | Who | What |
| --- | --- | --- |
| `GET /api/media/assets?kind=&q=&page=` | you | Your Immich library, newest first, or smart search with `q` |
| `GET` / `PATCH /api/media/assets/{id}` | you | One item; `{"excluded": true}` leaves it out of plans |
| `GET /api/media/assets/{id}/{thumbnail\|preview\|video\|original}` | you | Streamed from Immich |
| `POST /api/media/upload` | you | Raw file body, `X-Filename` header: adds it to Immich |
| `GET /api/status` | you | Immich, AI box and OpenRouter status for Settings |
| `GET` / `PUT /api/settings` | you | Caption voice, creator profile, hashtag placement, description check |
| `GET` / `POST /api/finals` | you (POST also Shortcut) | List final cuts; start one from an Immich `assetId` |
| `GET` / `PATCH` / `DELETE /api/finals/{id}` | you | One final cut; rename, notes, selected caption; forget it |
| `POST /api/finals/{id}/run` | you | Retry from the failed step, or `{"from":"captions","direction":"…"}` |
| `GET` / `POST /api/inspirations` | you (POST also Shortcut) | Inbox; share a reel by link or by Immich `assetId` |
| `POST /api/inspirations/{id}/make`, `/retry`, `/file` | you | Make (anyway), retry, attach a video picked from Immich |
| `/api/ideas/*`, `/api/plans/*`, `/api/shoot-list` | you | Ideas, plans, takes, clip pack, board, posting |
| `PATCH /api/plans/{id}`, `PATCH /api/plans/{id}/shots/{shotId}` | you | Column, title, notes, post-by date; tick a Film it shot as filmed |
| `/api/host/*` | worker | Jobs (claim, heartbeat, complete, fail), runs, finals, inspirations, plans, Kan sync |

"You" means your Clerk session. The Shortcut and the worker send their token in `X-Reel-Token`
(not `Authorization`, which Clerk reserves for its own sessions).

## Local development

```bash
cd web && cp .env.example .env   # DATABASE_URL to any Postgres, IMMICH_URL to Immich over Tailscale
npm install && npm run dev       # migrations run on start
npm test                         # includes Postgres tests on PGlite (in-process)
cd ../pipeline && uv sync && uv run pytest
```

After changing `web/src/lib/schema.ts`, run `npm run db:generate` and commit the new file in
`web/drizzle/`.
