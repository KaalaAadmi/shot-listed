# The Board in Kan

ShotListed keeps its Board and a board in your self-hosted [Kan](https://kan.bn) the same, in both directions.
Use whichever is handier; the other catches up within 30 seconds (a few seconds for edits made in ShotListed).

## Set up

1. Kan → **Settings → API → Create new key**. Put it in ShotListed's `.env` as `KAN_API_KEY`.
2. Optional: `KAN_WORKSPACE` (the workspace's slug or ID; default: your first workspace) and `KAN_BOARD`
   (default `ShotListed`). `KAN_URL` defaults to `http://kan:3000`, the Kan container on the `db` network.
3. `docker compose up -d` in `docker/shotlisted`. On the first sync ShotListed finds or makes the board, its lists
   and its labels, and makes a card for every plan (except skipped ones) and every open idea.

Settings → Connections shows when it last synced and the error if it failed. The worker asks for a sync every
`KAN_SYNC_SECONDS` (default 30; 0 turns it off).

## The board

| Kan list | ShotListed |
| --- | --- |
| Ideas | Ideas you're still chatting about or have briefed |
| Planned · Filming · Editing · Ready to post · Posted · Skipped | The plan's column on the Board |

## What syncs

| On the card | In ShotListed | Direction |
| --- | --- | --- |
| The list it's in | Plan status (Board column) | Both |
| Title | Plan or idea title | Both |
| Due date | The plan's **Post by** date | Both |
| Text under **Notes: write below this line** | The plan's **Notes** | Both |
| **Shots** checklist, one item per shot | Ticking a Film it shot = **Filmed** on the plan | Both |
| Everything above the Notes line | Link back, format, hooks, audio, edit notes, clip pack album, posted date and numbers | ShotListed → Kan |
| Labels Shoot day, Needs filming, Clip pack ready, Building, Build failed | Worked out from the plan | ShotListed → Kan (labels you add yourself are left alone) |

- **New card in Kan** (in any list) → a new idea in ShotListed, with the card's text as your first message. The
  card moves to Ideas.
- **Idea card moved on from Ideas** → if the idea has a brief, the plan is made and takes the card over;
  without a brief, the card goes back to Ideas.
- **Card deleted or archived in Kan** → a plan is skipped, an idea is dropped. Moving the plan back in ShotListed
  makes a new card.
- **Idea dropped in ShotListed** → its card is archived.
- **A shot that has a clip** (library, stock or a passing take) stays ticked; unticking it in Kan ticks it again.
- **Shots added, removed or reworded** → the checklist is rebuilt (the ticks come from ShotListed).
- **Both sides changed the same thing between syncs** → ShotListed's version wins.

## How it works

`web/src/lib/kan-sync.ts`. Each run reads the whole board once, then compares three versions of every field: the
plan or idea in ShotListed, the card in Kan, and what both were after the last run (`plans.kan.last`,
`ideas.kan.last`). Only Kan changed → it comes in; otherwise ShotListed's goes out. The board's list and label IDs
and the last outcome are in `sync_state`. Kan's webhooks aren't used: they need public HTTPS and aren't retried,
and polling one board every 30 seconds is cheap.
