# ShotListed — Database Schema

ShotListed's own database (`shotlisted`) on the homelab's shared PostgreSQL 17. Photos and videos, and everything
about them (dates, sizes, thumbnails, faces, search), live in **Immich**; these tables hold only what ShotListed adds.

- Source of truth: `web/src/lib/schema.ts` (Drizzle). Migrations: `web/drizzle/*.sql`, applied when the web app starts.
- IDs are UUIDs made by the app. Immich asset IDs are stored as text.
- Nested data is **jsonb**, always read and written whole, never queried inside. Times inside jsonb are ISO strings;
  top-level times are `timestamptz`.
- Only the web app connects. The worker goes through `/api/host/*`.

| Table | One row per | Key columns | jsonb |
| --- | --- | --- | --- |
| `settings` | the app (`id = 'app'`) | `updated_at` | `data`: caption prompt, content history, creator profile, hashtag placement, blank line before hashtags, check description first. Unset = default. |
| `library_flags` | Immich asset you left out of plans | `asset_id` (pk), `excluded` | — |
| `finals` | final cut (Captions screen) | `asset_id` (Immich, unique), `plan_id`, `title`, `title_is_default`, `notes`, `description_edited`, `description_prompt`, `captions_prompt`, `created_at` | `steps` (watch, describe, review, captions: status, times, error), `description`, `captions`, `selected`, `draft`, `feedback` (last 30 turns) |
| `jobs` | worker job | `type`, `status` (queued, running, done, failed), `attempts`, `lease_until`, `run_id`, `error`, `created_at` | `payload` |
| `runs` | progress bar / pipeline view | `kind` (inspiration, idea, plan, final), `subject_id`, `finished_at` | `steps`: name, status, times, summary, error |
| `inspirations` | shared reel | `url`, `shortcode` (unique), `source` (share, sync, upload), `note`, `status`, `immich_asset_id` (picked by hand), `video_file` (under the worker's DATA_DIR), `analysis_prompt`, `viability_prompt`, `overridden`, `plan_id`, `run_id`, `error` | `meta` (yt-dlp facts), `analysis`, `concept`, `viability` |
| `ideas` | your own idea | `title`, `status` (chatting, briefed, planned, dropped), `summary`, `folded`, `readiness`, `brief_source`, `plan_id` | `messages`, `brief` (a concept), `assumptions`, `questions`, `viability`, `prompts`, `kan` |
| `plans` | Reel Plan | `source_kind` + `source_id` (unique together), `title`, `format`, `status` (planned, filming, editing, ready, posted, skipped), `build` (building, ready, failed), `error`, `shoot_day`, `final_id`, `posted_at`, `due_date`, `notes`, `run_id`, `version`, `summary`, `folded`, `updated_at` | `kan` (card link and last-synced state), `concept`, `hooks`, `shots` (with alternates, Film it card, takes), `audio`, `edit_notes`, `clip_pack` (`status`, Immich `albumId`), `posted_numbers`, `history` (last 10 shot lists), `chat`, `prompts` |
| `sync_state` | small state with no row of its own (`kan-board`: board, list and label IDs; `kan-status`: last sync) | `key` (pk), `updated_at` | `value` |
| `stock` | Pexels search (`query\|portrait`) | `fetched_at` | `results` |

## Indexes

- `jobs`: partial index on `created_at` where `status = 'queued'` (the claim), and `(status, updated_at)` (cleanup).
- `finals.asset_id`, `inspirations.shortcode`, `plans (source_kind, source_id)`: unique.
- `finals.created_at`, `inspirations.created_at`, `ideas (status, updated_at)`, `plans.updated_at`, `plans.posted_at`, `runs.finished_at`.

## Concurrency

- **Job claim:** `UPDATE jobs … WHERE id = (SELECT id … WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`.
- **Plans:** every edit is `UPDATE … WHERE id = $1 AND version = $2`; a stale edit gets "The plan changed while you were doing that". Chat turns are appended with `chat || $turns::jsonb`.
- **Runs, final-cut steps, settings:** read-modify-write inside a transaction with `SELECT … FOR UPDATE`, because the web app and the worker can report at once.

## Retention

Replaces Mongo's TTL indexes: at most hourly (on the worker's claim), delete `jobs` done more than 30 days ago,
`runs` finished more than 30 days ago, and `stock` older than 30 days.

## Backups

The shared Postgres's `backup.sh` covers the `shotlisted` database with the others. Downloaded reels are in the
worker's data volume (`~/volumes/shotlisted`); everything else is in Immich.

## Changing the schema

1. Edit `web/src/lib/schema.ts`.
2. `cd web && npm run db:generate` (writes `drizzle/NNNN_*.sql`); read it.
3. Commit both. The next start of `shotlisted-web` applies it.
