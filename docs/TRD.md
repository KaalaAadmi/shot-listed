# ShotListed — Technical Requirements

Status legend: **Done** (built, typechecked, tested), **Partly done**, **Planned**.

December 2026: ShotListed moved from Vercel + MongoDB Atlas + the r2-storage service + Gemini to the homelab:
Docker on the K8 Plus, the shared PostgreSQL, Immich for every photo and video, and the AI box (OpenAI-compatible)
with OpenRouter as the fallback. Setup: [`HOMELAB.md`](HOMELAB.md).

---

## 1. Architecture

```mermaid
flowchart LR
  phone["iPhone<br/>Immich backup · share Shortcut"]
  web["shotlisted-web<br/>Next.js in Docker (K8 Plus)"]
  pg[("Shared PostgreSQL<br/>database shotlisted")]
  immich["Immich v3<br/>photos, videos, smart search"]
  worker["shotlisted-worker<br/>Python: ffmpeg, yt-dlp, Whisper"]
  box["AI box<br/>OpenAI-compatible"]
  or["OpenRouter<br/>(fallback)"]
  ig["Instagram<br/>(burner session)"]

  phone -->|backup| immich
  phone -->|Tailscale: Clerk session · Cloudflare Tunnel: Shortcut token| web
  web --> pg
  web -->|API key, server-side| immich
  worker -->|jobs API, host token| web
  worker -->|API key| immich
  worker --> ig
  web --> box
  worker --> box
  web -.-> or
  worker -.-> or
```

| Component | Role | Status |
| --- | --- | --- |
| **Web app** (`web/`, container `shotlisted-web`) | UI, API, auth, captions, plans, job queue, Immich proxy | Done |
| **Worker** (`pipeline/`, container `shotlisted-worker`) | Media jobs: describe final cuts, download and analyse shared reels, check takes, clip packs | Done |
| **Immich** (its own stack) | Backup from the phone, thumbnails, transcodes, CLIP smart search, albums | Running (v3) |
| **AI box** | Local models behind an OpenAI-compatible endpoint (llama.cpp / llama-swap, or LiteLLM in front) | Not set up yet: everything falls back to OpenRouter |

## 2. Technology choices

| Area | Choice | Why |
| --- | --- | --- |
| Web framework | Next.js 16 (App Router), React 19, Tailwind 4, `output: "standalone"` | A small Node server in Docker. Cache Components is off: every screen is private and per-user. |
| Auth | Clerk, single owner via `OWNER_USER_ID` | Unchanged. |
| Database | Shared PostgreSQL 17, Drizzle ORM, `postgres` driver | One Postgres for the homelab; typed tables with jsonb for nested data; migrations in `web/drizzle`, applied on start. |
| Media | Immich v3 API | It already backs up, thumbnails, transcodes and searches every photo and video; no second copy. |
| Video understanding | Frames every 1.5 s (max 16) + Whisper transcript → vision model | Works with any local vision model; no video-capable cloud model needed. |
| Models | OpenAI-compatible chat API: AI box first, OpenRouter fallback, per role | Local by default, cloud when the box is off or busy. |
| Transcription | faster-whisper on the K8 Plus CPU (`small`, int8), or an OpenAI-compatible server (`WHISPER_URL`) | Reels are short; the AI box can take it over later. |
| Worker language | Python 3.12 with `uv` | yt-dlp, faster-whisper and ffmpeg tooling. |
| Stock footage | Pexels API | Free, cached 30 days. |

## 3. Web app

### 3.1 Auth — Done

- Pages require a Clerk session (`src/proxy.ts`); API routes check callers themselves (`src/lib/auth.ts`).
- Callers:
  - `owner`: your Clerk session; the user ID must equal `OWNER_USER_ID`.
  - `shortcut`: header `X-Reel-Token: <SHORTCUT_TOKEN>`.
  - `host` (the worker): header `X-Reel-Token: <HOST_TOKEN>`.
- Tokens use `X-Reel-Token`, not `Authorization`, because Clerk reads `Authorization` as its own session token. Comparison is constant-time.
- Unexpected errors return a generic message; details go to the container logs.

### 3.2 The library is Immich — Done

`src/lib/immich.ts` (server-only) and `src/lib/immich-rules.ts` (pure):

- Listing: `POST /api/search/metadata` with `order: desc`, `visibility: timeline` (so archived, hidden and locked items stay out), an optional `type` and, with `IMMICH_LIBRARY_ALBUM_ID`, `albumIds`. Paging uses Immich's own `nextPage`.
- Search: `POST /api/search/smart` (CLIP), same filters.
- Durations: v3 sends milliseconds (`duration: number | null`); older servers sent `"H:MM:SS.ffffff"`; both are read.
- Media: `/api/media/assets/{id}/{thumbnail|preview|video|original}` proxies Immich's `/assets/{id}/thumbnail?size=…`, `/video/playback` and `/original` with the server's key. `Range` passes through (videos seek, Safari plays), thumbnails are cacheable for a day. The browser never sees the key or Immich itself.
- "Never use in plans" is the only thing ShotListed stores about an asset (`library_flags`).
- Final cuts, takes and reels Instagram wouldn't hand over are **picked** from Immich (`ImmichPicker`), with **Upload a file** for something the phone hasn't backed up yet (`POST /api/media/upload` → Immich `POST /api/assets`).
- Gone with the move: the uploader (hashing, multipart, resume), duplicate detection, tagging and embeddings (Immich covers backup dedup and search), the storage connector and the Mac agent.

### 3.3 Captions engine — Done

Code: `src/lib/captions/`, `src/lib/finals.ts`, `src/app/api/finals/**`, worker `pipeline/pipeline/finals.py`.

1. **Watch** (worker, job `describe-final`): downloads the original from Immich, takes a JPEG frame every 1.5 s (at most 16, spread evenly, each labelled with its time) and a Whisper transcript with timestamps. A reel without an audio track skips Whisper; a failed transcript doesn't stop the description.
2. **Describe** (worker): [`prompts/describe-reel.md`](../prompts/describe-reel.md) v2 on the vision model; the web app validates the reply with `descriptionSchema` (`POST /api/host/finals/{id}/described`). The worker reports both steps through `POST /api/host/finals/{id}/steps`.
3. **Review** (you), unless turned off.
4. **Captions** (web app, `after()`): your prompt, your content history and a short engine contract, on the writer model. Code then enforces at most 3 options, at most 5 hashtags (cleaned, deduped), stray hashtags moved out of the text, and a valid recommended option.

Runs:

- A step still "running" after 20 minutes is shown as failed and can be retried. A `describe-final` job that fails three times marks its step failed.
- The page polls every 2 seconds while a step runs; a double tap can't start two runs.
- Retrying from **Describe** runs the whole worker job again (frames are cheap).

### 3.3a Description check, caption drafts and feedback — Done (phase 3b)

Builds on the engine above; runs in the web app.

**Description check.**

- A new step `review` sits between `describe` and `captions`. With Settings → Captions → **Check the description first** on (the default), the run stops there with the step in `needs_you`, and the page shows the description as editable fields: hook, each beat's on-screen text and speech, the full on-screen text list, spoken words, call to action.
- **Write captions** saves the edits (`descriptionEdited: true`) and starts `captions`. With the setting off, `review` is `skipped` and the run goes straight through, as today.
- **New captions** and the feedback chat always use the corrected description.

**Drafts.**

- `finals.draft` holds your own caption: `{ lines: string[], hashtags: string[] }`, saved as you edit (same debounce as the selected caption).
- Each line of each option, and each option's hashtag set, has **Add to draft**. Lines can be typed, pasted, moved and deleted. The preview and counts reuse `instagram-format.ts`.
- **Use this** sets `selected` to `{ captionId: "draft", text, hashtags }`, so copying works exactly as for a picked option.

**Feedback.** Prompt and schema: [`prompts/caption-feedback.md`](../prompts/caption-feedback.md).

- `POST /api/finals/{id}/feedback` with `{ draft, question? }`. One call to the writer model (AI box, then OpenRouter). It typically takes 5–30 seconds, so no background step is needed.
- System prompt: your v3.0 prompt, your content history, then a short feedback contract.
- Context: the (corrected) description, the three options, the draft, and the last 10 turns of the thread.
- Reply, as structured JSON:
  - `verdict` (`strong`, `good`, `needs work`) and `score` out of 10;
  - `checks`: `hook`, `structure`, `lineLength`, `keywords`, `hashtags`, `limits`, each `{ ok, note }`;
  - `suggestions`: each `{ id, kind: "replace_line" | "add_line" | "remove_line" | "hashtags", line?, text, why }`;
  - `answer`: free text for your question.
- The schema is closed, as for captions.
- **Apply** on a suggestion edits the draft in the browser; nothing is applied without a tap.
- The thread is stored in `finals.feedback` (each turn has the question, a snapshot of the draft and the reply), capped at 30 turns. **Clear** starts a fresh thread.
- Code checks the model's claims that are checkable: character count, hashtag count, hashtags present, blank lines. Where they disagree, code wins and the reply says so.

### 3.4 Instagram-safe copy — Done

`src/lib/captions/instagram-format.ts`:

- line endings normalised;
- leading and trailing spaces trimmed per line;
- runs of blank lines collapsed to one line holding U+2800 (Braille Pattern Blank);
- hashtags placed on the last line, optionally after a spacer, or left out for the first comment;
- warnings past 2,200 characters or 5 hashtags.

Clipboard uses the Clipboard API with a textarea fallback for older iOS.

### 3.5 Jobs API for the worker — Done

- The worker never connects to Postgres; it uses the web app's API with `HOST_TOKEN`:
  - `POST /api/host/jobs/claim` → the next job, leased for 10 minutes;
  - `POST /api/host/jobs/{id}/heartbeat` extends the lease;
  - `POST /api/host/jobs/{id}/complete` or `/fail`.
- Claiming is one `UPDATE … WHERE id = (SELECT … WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, so two workers never take the same job.
- Expired leases go back to `queued`, up to 3 attempts; then `failed`, and the failure is written to what the job was about (final cut step, shared reel, take, clip pack).
- The claim route also clears, at most hourly, finished jobs and runs and Pexels searches older than 30 days (what Mongo's TTL indexes used to do).
- Every step writes events to `runs` (`POST /api/host/runs/{runId}/events`), which drive the live pipeline view.

### 3.6 Live pipeline view — Partly done

- Done: the Captions step strip.
- A React Flow (`@xyflow/react`) diagram per run, from `runs`. It polls every 2 seconds while anything is active, and each node opens that step's output.

### 3.7 Ideas and plan chat — Done (phases 8 and 8b). Plans are built in the web app's background (`after()`), not as a worker job

**One plan input for both routes.** Inspiration analysis and your own ideas both produce a **concept** with the same schema (`conceptSchema`):

- `title`, `format`, `hook`, `lengthSeconds`, `why`;
- `beats[]`, each `{ n, seconds, shows, onScreenText, spoken, sound? }`;
- `onScreenText[]`;
- `audio`: `{ idea, url?, searchTerms[] }`.

The `plan` job takes `{ source: { kind: "inspiration" | "idea", id }, concept }`, so matching, Film it cards, shot order, on-screen text and the clip pack are one code path.

**Idea chat** (`/ideas/{id}`). Prompts: [`prompts/idea-coach.md`](../prompts/idea-coach.md), [`prompts/brief-maker.md`](../prompts/brief-maker.md), [`prompts/viability-judge.md`](../prompts/viability-judge.md), [`prompts/chat-summariser.md`](../prompts/chat-summariser.md).

- `POST /api/ideas/{id}/messages` with `{ text }` → the writer model's reply.
- The system prompt is an idea-coach contract plus your v3.0 prompt (niche, audience, voice), your content history, and the formats of your last 10 posted plans (for freshness).
- The coach asks questions, pushes back on weak hooks and formats you've used recently, and suggests twists. It never writes the brief until asked.
- **Make the brief** (`POST /api/ideas/{id}/brief`) → one structured call returning a concept. You can edit it field by field, or paste a brief instead (it's parsed into the same shape and you confirm it).
- **Make the plan** queues `plan` with the brief.
- The viability score is computed for ideas too, but only shown: no Skip verdict, **Make anyway** is the default.
- Chats are kept, up to 60 turns; older turns are summarised into one note the model sees.

**Plan chat** (on every plan). Prompts: [`prompts/plan-chat.md`](../prompts/plan-chat.md), [`prompts/chat-summariser.md`](../prompts/chat-summariser.md); `find_clip` uses [`prompts/clip-grader.md`](../prompts/clip-grader.md).

- `POST /api/plans/{id}/messages` with `{ text }`.
- The model sees the plan, the concept, each beat's alternates with their grades, and the Film it cards. It replies with text plus `operations`:
  - `reorder`, `set_length`, `change_text`, `use_alternate`, `make_film_it`, `remove_shot` and `add_shot`;
  - `find_clip`, with a plain-words description of what to look for.
- The server applies the operations that need no search at once and saves a new version (`plans.version` goes up; the previous shot list goes into `plans.history`, last 10 kept). **Undo** restores the previous version.
- `find_clip` runs in the web app's background: Immich's smart search for the description, then the clip grader, as when the plan was built. The chat shows "Looking for clips…" until it finishes. Weak clips are still never placed: if nothing grades Exact or Works, the beat becomes a Film it card and the reply says so.

### 3.8 Prompts and models

Every model call has one prompt file in [`prompts/`](../prompts/README.md), at the repo root, loaded by both the web app and the worker. Each file holds the system prompt, the user message template (`{{variables}}`), the output schema (`prompts/schemas/*.json`), what code checks or overrides afterwards, and test cases. `web/tests/prompts.test.mts` checks that every file parses, that its variables are declared, and that every schema is closed (accepted by OpenAI-style structured outputs, llama.cpp grammars and OpenRouter providers).

| Prompt | Used by | Model |
| --- | --- | --- |
| `describe-reel` (v2) | `describe-final` (§4) | vision, frames + transcript |
| Your v3.0 prompt + `ENGINE_CONTRACT` (in `engine.ts`) | Captions: write (§3.3) | caption |
| `caption-feedback` | Captions: feedback (§3.3a) | caption |
| `inspiration-analysis` (v2) | `analyse-inspiration` (§4) | vision, frames + transcript |
| `viability-judge` | After `analyse-inspiration`; ideas (§3.7) | caption |
| `clip-grader` (v2) | Building a plan, `find_clip`, clip coverage for the viability score | vision |
| `plan-writer` | Building a plan (§3.7) | caption |
| `plan-chat` | Plan chat (§3.7) | caption |
| `idea-coach` | Idea chat (§3.7) | caption |
| `brief-maker` | Make the brief, Paste a brief (§3.7) | caption |
| `chat-summariser` | Long idea and plan chats (§3.7) | cheap |
| `take-checker` | `check-take` (§4) | vision |
| `content-history-writer` | Board → Posted (phase 10, optional) | caption |

Models (`web/src/lib/models.ts`, `pipeline/pipeline/models.py`): `caption` is the **writer** role, `vision` and `cheap` the **vision** role. Each role calls an OpenAI-compatible `/chat/completions` with `response_format: json_schema`: the AI box (`LLM_BASE_URL`, `LLM_WRITER_MODEL` / `LLM_VISION_MODEL`) first, then OpenRouter (`OPENROUTER_*`) if the box is down, errors or returns something that isn't JSON. `MODEL_ROUTE_WRITER` / `MODEL_ROUTE_VISION` = `auto` | `local` | `cloud`. Replies tolerate code fences and `<think>` blocks from reasoning models, and are validated with zod.

Your voice comes from Settings, never from the files:

- captions and caption feedback use your **v3.0 prompt** and **Content history**;
- the idea coach, viability judge, plan writer and plan chat use the **Creator profile** (new setting; default drafted in `prompts/creator-profile.default.md`) and your Content history.

That way the caption rules (five lines, hashtags, the Section 8 layout) don't leak into idea chats and plans.

Every stored model result records `promptId` and `promptVersion`, so you can compare before and after a prompt change.

### 3.9 Kan board sync — Done

The Board and a board in the self-hosted Kan are kept the same both ways: lists ↔ status, title, due date ↔ post-by date, the Notes section ↔ plan notes, the Shots checklist ↔ filmed ticks, new Kan cards → ideas. Three-way compare against the last synced state; ShotListed wins a clash. The worker triggers it every 30 s (`POST /api/host/kan/sync`), and edits in ShotListed kick one a few seconds later. Details: [`KAN.md`](KAN.md).

## 4. Worker — Done. Jobs: `describe-final`, `ingest-inspiration`, `analyse-inspiration`, `check-take`, `clip-pack`

`pipeline/` in the `shotlisted-worker` container on the K8 Plus. It polls for jobs every 5 seconds and keeps the lease alive with a heartbeat thread. Data volume `/data`: downloaded reels (`inspirations/<id>.mp4`), the Whisper model, and the Instagram cookie file if used.

| Job | What it does |
| --- | --- |
| `describe-final` | Frames + transcript of your final cut from Immich, then `describe-reel` (§3.3). |
| `ingest-inspiration` | yt-dlp with the burner's cookies: video, caption, creator, counts, audio name. Saves the video to `/data/inspirations/<id>.mp4`. |
| `analyse-inspiration` | Frames + transcript of the downloaded reel (or of one you picked from Immich), then [`prompts/inspiration-analysis.md`](../prompts/inspiration-analysis.md) v2: concept, emotion, CTA, why it works, what it needs. The web app then scores it ([`prompts/viability-judge.md`](../prompts/viability-judge.md)); clip coverage comes from the clip grader on each beat's smart-search results. |
| `check-take` | Downloads the take from Immich; ffmpeg checks (orientation, resolution, length, darkness), then the vision model ([`prompts/take-checker.md`](../prompts/take-checker.md)) compares three frames with the card. Pass / Usable / Reshoot. |
| `clip-pack` | Trims each library video with half-second handles, uploads the copies to Immich as **archived** assets named `01_hook.mp4`, `02_shot.mp4`… and dated one second apart so they sort in shot order, adds photos as they are, and creates an album "ShotListed · <title> · <date>" whose description lists what's still missing. The plan links to the album. |

Notes:

- Matching (web app): Immich smart search returns the closest items (excluded ones filtered out); the clip grader looks at their JPEG previews and grades Exact / Works / Weak / No. Immich's small thumbnails are WebP, which llama.cpp can't read, so the grader gets previews.
- Instagram is less suspicious of a home connection than of a data centre. If yt-dlp is still challenged, save the reel to the phone and pick it from Immich on the Inbox card.

## 5. Data — Done

Tables in [`DATABASE_SCHEMA.md`](DATABASE_SCHEMA.md). `web/src/lib/schema.ts` is the source of truth; `npm run db:generate` writes the next migration; `src/instrumentation.ts` applies pending migrations when the server starts (`drizzle-orm` migrator, which takes a lock, so two containers starting together are safe). Nested data (steps, captions, shots, chats, history) is jsonb, always read and written whole; appends use `jsonb ||`, and concurrent writers are kept apart by the plan `version` guard or a row lock (`SELECT … FOR UPDATE`).

## 6. Limits that shape the design

| Limit | Value | Design response |
| --- | --- | --- |
| K8 Plus | Ryzen 7 8845HS, 32 GB, 1 TB, shared with every other service | Worker limited to 4 CPUs (`WORKER_CPUS`); Whisper `small` int8; ffmpeg `veryfast`. |
| Cloudflare Tunnel | 100 MB request bodies on the free plan | Only the Shortcut uses the tunnel; uploads go over Tailscale. |
| Vision models | Image count and size per request | At most 16 frames at 768 px for a reel; 5 previews per clip-grader call. |
| Instagram | 5 hashtags, 2,200 characters | Enforced in code. |
| Pexels | 200 requests/hour, 20,000/month | Cache by query in `stock`. |

## 7. Configuration

[`deploy/.env.example`](../deploy/.env.example) lists every variable, with notes; `web/.env.example` is the same for local development.

| Variable | Used by | For |
| --- | --- | --- |
| `DATABASE_URL` (compose builds it from `DB_PASSWORD`) | web | Postgres |
| `IMMICH_URL`, `IMMICH_API_KEY`, `IMMICH_PUBLIC_URL`, `IMMICH_LIBRARY_ALBUM_ID` | web, worker | Immich |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `OWNER_USER_ID` | web | Auth |
| `SHORTCUT_TOKEN`, `HOST_TOKEN` | web, worker | Non-browser callers |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_WRITER_MODEL`, `LLM_VISION_MODEL` | web, worker | The AI box |
| `OPENROUTER_API_KEY`, `OPENROUTER_WRITER_MODEL`, `OPENROUTER_VISION_MODEL` | web, worker | Fallback |
| `MODEL_ROUTE_WRITER`, `MODEL_ROUTE_VISION` | web, worker | `auto` / `local` / `cloud` |
| `WHISPER_URL`, `WHISPER_MODEL` | worker | Transcription |
| `SHOTLISTED_URL`, `DATA_DIR`, `IG_COOKIES_FILE` | worker | Set by compose; cookies optional |
| `PEXELS_API_KEY`, `NTFY_TOPIC`, `NTFY_URL`, `APP_URL` | web | Stock, notifications |

## 8. Testing

| Layer | How | Status |
| --- | --- | --- |
| Pure logic (caption engine, Instagram format, plan rules, ideas, inspirations, Immich records) | `node --test` | Done |
| Postgres: job claim with SKIP LOCKED, lease expiry and attempts, fail/requeue, cleanup, run steps | `node --test` on PGlite with the real migrations (`tests/db.test.mts`) | Done |
| Model client: request shape, images, fallback, `<think>`/fence parsing | `node --test` and `pytest` with fake transports | Done |
| Prompts: every file parses, variables declared, schemas closed | `node --test` | Done |
| Worker jobs on generated video (take checks, clip-pack album, describe-final, analyse from file or Immich, ingest to the data dir) | `pytest`, network faked | Done |
| Built server against a real Postgres, fake Immich and fake model: migrations on start, Shortcut → ingest → analyse → fail, describe-final through the real worker | Manual smoke run | Done once (December 2026) |
| Against the real Immich, AI box and OpenRouter | First run on the K8 Plus ([`HOMELAB.md`](HOMELAB.md) §7) | Planned |

CI (`.github/workflows/images.yml`) runs typecheck, lint and both test suites, then builds and pushes the two images.

## 9. Security

- The Immich API key lives only in the two containers; the browser gets media through ShotListed with a Clerk session. Give the key only the permissions in `deploy/.env.example`.
- The `shotlisted` Postgres login owns only its own database.
- Only the Shortcut needs the Cloudflare Tunnel; restrict that hostname to `POST /api/inspirations` with a Cloudflare rule ([`HOMELAB.md`](HOMELAB.md) §5). You use the app over Tailscale.
- Tokens are long random strings (`openssl rand -hex 32`), compared in constant time.
- The burner account's cookies live only in the worker's data volume.
- With the AI box, frames and transcripts stay at home; on the OpenRouter fallback they go to whichever provider serves the model. Pin `MODEL_ROUTE_*=local` to keep everything local once the box is reliable.
