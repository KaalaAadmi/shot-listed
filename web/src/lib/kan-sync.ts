import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "./db.ts";
import { env } from "./env.ts";
import { immichLink } from "./immich.ts";
import { kan, KanError, type KanBoard, type KanCard } from "./kan.ts";
import { withoutKicks } from "./kan-kick.ts";
import {
  desiredLabels,
  extractNotes,
  hash,
  htmlToText,
  ideaDescription,
  isoOrNull,
  KAN_LABELS,
  KAN_LISTS,
  linkOf,
  normaliseNotes,
  planDescription,
  sameDate,
  shotItemTitle,
  SHOTS_CHECKLIST,
  structureOf,
  threeWay,
  type LabelKey,
  type ListKey,
} from "./kan-rules.ts";
import { shotDone, type PlanStatus } from "./plan-rules.ts";
import { createPlan, setStatus } from "./plans.ts";
import type { IdeaRow, KanLink, PlanRow } from "./schema.ts";

// Keeps the Board and a board in your self-hosted Kan the same, both ways (docs/KAN.md).
// The worker calls POST /api/host/kan/sync every 30 seconds, and edits in ShotListed kick one a few
// seconds later. Each run reads the whole Kan board once, then for every plan and idea compares
// ShotListed, Kan and what both looked like after the last run (KanLink.last): a field only Kan
// changed comes into ShotListed, anything else goes out to Kan. On a clash ShotListed wins.

type BoardState = { workspaceId: string; boardId: string; lists: Partial<Record<ListKey, string>>; labels: Partial<Record<LabelKey, string>> };
type Card = KanCard & { listId: string };
export type KanStatus = { at: string; ok: boolean; error: string | null; cards: number; changes: number };

const { plans, ideas, syncState } = schema;

async function readState<T>(key: string): Promise<T | null> {
  const [row] = await db().select().from(syncState).where(eq(syncState.key, key));
  return (row?.value as T) ?? null;
}

async function writeState(key: string, value: object): Promise<void> {
  await db()
    .insert(syncState)
    .values({ key, value: value as Record<string, unknown> })
    .onConflictDoUpdate({ target: syncState.key, set: { value: value as Record<string, unknown>, updatedAt: new Date() } });
}

/** The board, made on first use with its lists and labels; anything renamed or deleted in Kan is found or made again. */
async function ensureBoard(): Promise<{ state: BoardState; board: KanBoard }> {
  const e = env();
  let state = await readState<BoardState>("kan-board");
  let board: KanBoard | null = null;
  if (state) {
    board = await kan.board(state.boardId).catch((err: unknown) => {
      if (err instanceof KanError && err.status === 404) return null;
      throw err;
    });
  }
  if (!state || !board) {
    const workspaces = await kan.workspaces();
    const want = e.KAN_WORKSPACE?.toLowerCase();
    const ws = want ? workspaces.find((w) => [w.publicId, w.slug, w.name].some((x) => x.toLowerCase() === want)) : workspaces[0];
    if (!ws) throw new Error(want ? `No Kan workspace called "${e.KAN_WORKSPACE}"` : "This Kan key has no workspace");
    const existing = (await kan.boards(ws.publicId)).find((b) => b.name.toLowerCase() === e.KAN_BOARD.toLowerCase());
    const boardId = existing?.publicId ?? (await kan.createBoard(ws.publicId, e.KAN_BOARD, KAN_LISTS.map((l) => l.name))).publicId;
    state = { workspaceId: ws.publicId, boardId, lists: {}, labels: {} };
    board = await kan.board(boardId);
  }

  let changed = false;
  for (const l of KAN_LISTS) {
    if (state.lists[l.key] && board.lists.some((x) => x.publicId === state!.lists[l.key])) continue;
    const found = board.lists.find((x) => x.name.toLowerCase() === l.name.toLowerCase());
    state.lists[l.key] = found?.publicId ?? (await kan.createList(state.boardId, l.name)).publicId;
    changed = true;
  }
  for (const [key, l] of Object.entries(KAN_LABELS) as [LabelKey, { name: string; colour: string }][]) {
    if (state.labels[key] && board.labels.some((x) => x.publicId === state!.labels[key])) continue;
    const found = board.labels.find((x) => x.name.toLowerCase() === l.name.toLowerCase());
    state.labels[key] = found?.publicId ?? (await kan.createLabel(state.boardId, l.name, l.colour)).publicId;
    changed = true;
  }
  await writeState("kan-board", state);
  if (changed) board = await kan.board(state.boardId);
  return { state, board };
}

let running: Promise<KanStatus | null> | null = null;

/** One sync. Concurrent calls share the run in progress. Null when Kan isn't set up. */
export function syncKan(): Promise<KanStatus | null> {
  if (!env().KAN_API_KEY) return Promise.resolve(null);
  running ??= withoutKicks(run).finally(() => {
    running = null;
  });
  return running;
}

export async function kanStatus(): Promise<(KanStatus & { configured: boolean }) | { configured: false }> {
  if (!env().KAN_API_KEY) return { configured: false };
  const s = await readState<KanStatus>("kan-status");
  return s ? { ...s, configured: true } : { configured: true, at: "", ok: true, error: null, cards: 0, changes: 0 };
}

async function run(): Promise<KanStatus> {
  let changes = 0;
  let cardCount = 0;
  try {
    const { state, board } = await ensureBoard();
    const ctx = new Ctx(state, () => changes++);
    const cards = new Map<string, Card>();
    for (const l of board.lists) for (const c of l.cards) cards.set(c.publicId, { ...c, listId: l.publicId });
    cardCount = cards.size;

    const planRows = await db().select().from(plans);
    const ideaRows = await db().select().from(ideas);
    const linked = new Set<string>([...planRows, ...ideaRows].flatMap((r) => (r.kan?.cardId ? [r.kan.cardId] : [])));

    // Cards ShotListed made whose link was lost, then cards you made in Kan: those become ideas.
    for (const c of cards.values()) {
      if (linked.has(c.publicId)) continue;
      const link = linkOf(c.description);
      if (link) {
        const row = link.kind === "plan" ? planRows.find((p) => p.id === link.id) : ideaRows.find((i) => i.id === link.id);
        if (row && !row.kan?.cardId) {
          row.kan = { cardId: c.publicId };
          linked.add(c.publicId);
        }
        continue; // a card for something deleted in ShotListed: left alone
      }
      ideaRows.push(await ctx.ideaFromCard(c));
      linked.add(c.publicId);
    }

    // One bad item must not stop the rest: errors are collected and the first is shown in Settings.
    const errors: string[] = [];
    const each = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (err) {
        console.error(`Kan sync: ${what} failed:`, err);
        errors.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
        if (err instanceof KanError && err.status === 429) throw err; // rate-limited: stop, try again next time
      }
    };
    for (const i of ideaRows) await each(`idea "${i.title}"`, () => ctx.idea(i, i.kan?.cardId ? cards.get(i.kan.cardId) : undefined, planRows));
    for (const p of planRows) await each(`plan "${p.title}"`, () => ctx.plan(p, p.kan?.cardId ? cards.get(p.kan.cardId) : undefined));
    const status = { at: new Date().toISOString(), ok: !errors.length, error: errors[0]?.slice(0, 300) ?? null, cards: cardCount, changes };
    await writeState("kan-status", status);
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("Kan sync failed:", err);
    const status = { at: new Date().toISOString(), ok: false, error: message.slice(0, 300), cards: cardCount, changes };
    await writeState("kan-status", status).catch(() => undefined);
    return status;
  }
}

class Ctx {
  constructor(
    private state: BoardState,
    private changed: () => void,
  ) {}

  private listId = (key: ListKey) => this.state.lists[key]!;
  private keyOf = (listId: string): ListKey | null => (Object.entries(this.state.lists).find(([, id]) => id === listId)?.[0] as ListKey) ?? null;
  private appUrl = () => env().APP_URL;

  private async savePlanLink(id: string, kan: KanLink | null) {
    await db().update(plans).set({ kan }).where(eq(plans.id, id));
  }
  private async saveIdeaLink(id: string, kan: KanLink | null) {
    await db().update(ideas).set({ kan }).where(eq(ideas.id, id));
  }

  /** A card you added in Kan becomes an idea; what you wrote on it is the first message. */
  async ideaFromCard(c: Card): Promise<IdeaRow> {
    const text = normaliseNotes(htmlToText(c.description ?? ""));
    const now = new Date();
    const row = {
      id: randomUUID(),
      title: c.title.slice(0, 80),
      status: "chatting" as const,
      messages: text ? [{ at: now.toISOString(), role: "you" as const, text }] : [],
      kan: { cardId: c.publicId } as KanLink,
      createdAt: now,
      updatedAt: now,
    };
    await db().insert(ideas).values(row);
    this.changed();
    const [saved] = await db().select().from(ideas).where(eq(ideas.id, row.id));
    return saved;
  }

  async idea(i: IdeaRow, c: Card | undefined, planRows: PlanRow[]): Promise<void> {
    // An idea's plan exists as soon as it's created; idea.planId is only set once the plan has built.
    const planId = i.planId ?? planRows.find((p) => p.sourceKind === "idea" && p.sourceId === i.id)?.id ?? null;
    const active = (i.status === "chatting" || i.status === "briefed") && !planId;
    const link = i.kan;

    if (link?.cardId && !c) {
      // Deleted or archived in Kan.
      if (active) {
        await db().update(ideas).set({ status: "dropped", updatedAt: new Date() }).where(eq(ideas.id, i.id));
        this.changed();
      }
      await this.saveIdeaLink(i.id, { removed: true });
      return;
    }

    if (c && planId) {
      // The idea became a plan: the plan takes the card over.
      const plan = planRows.find((p) => p.id === planId);
      if (plan && !plan.kan?.cardId) {
        plan.kan = { cardId: c.publicId };
        await this.savePlanLink(plan.id, plan.kan);
      }
      await this.saveIdeaLink(i.id, null);
      return;
    }

    if (c && i.status === "dropped") {
      await kan.archiveCard(c.publicId);
      await this.saveIdeaLink(i.id, { removed: true });
      this.changed();
      return;
    }

    if (!c) {
      if (!active || link?.removed) return;
      const description = ideaDescription(i, this.appUrl());
      const card = await kan.createCard({ title: i.title, description, listPublicId: this.listId("ideas"), labelPublicIds: [] });
      await this.saveIdeaLink(i.id, { cardId: card.publicId, last: { title: i.title, list: "ideas", descHash: hash(description) } });
      this.changed();
      return;
    }

    if (!active) return;
    const last = link?.last ?? {};
    const where = this.keyOf(c.listId);

    // Moved on from Ideas: with a brief, that makes the plan; without one it goes back.
    if (where && where !== "ideas") {
      if (i.brief) {
        const planId = await createPlan("idea", i.id);
        const status = where === "posted" || where === "skipped" ? "planned" : where;
        await db()
          .update(plans)
          .set({ status, kan: { cardId: c.publicId, last: { list: status } } })
          .where(eq(plans.id, planId));
        await this.saveIdeaLink(i.id, null);
        this.changed();
        return;
      }
      await kan.updateCard(c.publicId, { listPublicId: this.listId("ideas") });
      this.changed();
    }

    let title = i.title;
    const t = threeWay(last.title, i.title, c.title);
    if (t === "pull") {
      title = c.title.slice(0, 80);
      await db().update(ideas).set({ title, updatedAt: new Date() }).where(eq(ideas.id, i.id));
      this.changed();
    } else if (t === "push") {
      await kan.updateCard(c.publicId, { title: i.title });
      this.changed();
    }

    const description = ideaDescription(i, this.appUrl());
    if (hash(description) !== last.descHash) {
      await kan.updateCard(c.publicId, { description });
      this.changed();
    }
    await this.saveIdeaLink(i.id, { cardId: c.publicId, last: { title, list: "ideas", descHash: hash(description) } });
  }

  async plan(p: PlanRow, c: Card | undefined): Promise<void> {
    if (p.kan?.cardId && !c) {
      // Deleted or archived in Kan: the plan is skipped. Moving it back in ShotListed makes a new card.
      if (p.status !== "skipped") await setStatus(p.id, "skipped");
      await this.savePlanLink(p.id, { removed: true });
      this.changed();
      return;
    }
    if (!c) {
      if (p.status === "skipped") return;
      const notes = normaliseNotes(p.notes);
      const card = await kan.createCard({
        title: p.title,
        description: this.planDescription(p, notes),
        listPublicId: this.listId(p.status),
        labelPublicIds: desiredLabels(p).map((k) => this.state.labels[k]!),
        dueDate: isoOrNull(p.dueDate),
      });
      this.changed();
      c = { ...card, description: card.description ?? null, labelPublicIds: card.labelPublicIds ?? card.labels?.map((l) => l.publicId) ?? [], checklists: card.checklists ?? [], listId: this.listId(p.status) };
      p.kan = { cardId: card.publicId, last: { list: p.status, title: p.title, dueDate: isoOrNull(p.dueDate), notes, descHash: this.summaryHash(p) } };
    }
    await this.reconcilePlan(p, c);
  }

  /** Changes only when ShotListed's part of the description does, whatever the notes say. */
  private summaryHash = (p: PlanRow) => hash(this.planDescription(p, ""));

  private planDescription(p: PlanRow, notes: string) {
    return planDescription(p, notes, { appUrl: this.appUrl(), albumUrl: p.clipPack.albumId ? immichLink(`/albums/${p.clipPack.albumId}`) : null });
  }

  private async reconcilePlan(p: PlanRow, c: Card): Promise<void> {
    const last = { ...(p.kan?.last ?? {}) };
    const card: Parameters<typeof kan.updateCard>[1] = {};
    const local: { status?: PlanStatus; title?: string; dueDate?: Date | null; notes?: string } = {};

    // Column
    const where = this.keyOf(c.listId);
    const s = where && where !== "ideas" ? threeWay<string>(last.list, p.status, where) : "push";
    if (s === "pull") local.status = where as PlanStatus;
    else if (s === "push") card.listPublicId = this.listId(p.status);
    last.list = local.status ?? p.status;

    // Title
    const t = threeWay(last.title, p.title, c.title);
    if (t === "pull") local.title = c.title;
    else if (t === "push") card.title = p.title;
    last.title = local.title ?? p.title;

    // Post-by date
    const due = isoOrNull(p.dueDate);
    const d = threeWay<string | null>(last.dueDate, due, isoOrNull(c.dueDate), sameDate);
    if (d === "pull") local.dueDate = c.dueDate ? new Date(c.dueDate) : null;
    else if (d === "push") card.dueDate = due;
    last.dueDate = d === "pull" ? isoOrNull(c.dueDate) : due;

    // Notes (the part of the description under the Notes line)
    const mine = normaliseNotes(p.notes);
    const theirs = extractNotes(c.description);
    const n = threeWay(last.notes, mine, theirs);
    const notes = n === "pull" ? theirs : mine;
    if (n === "pull") local.notes = theirs;
    last.notes = notes;

    // The rest of the description is ShotListed's: rewritten when it changes or when your notes changed here.
    // Notes you wrote in Kan are not written back just to tidy them.
    const summary = this.summaryHash(p);
    if (n === "push" || summary !== last.descHash) card.description = this.planDescription(p, notes);
    last.descHash = summary;

    if (Object.keys(card).length) {
      await kan.updateCard(c.publicId, card);
      this.changed();
    }
    if (Object.keys(local).length) {
      const { status, ...rest } = local;
      if (Object.keys(rest).length) await db().update(plans).set({ ...rest, updatedAt: new Date() }).where(eq(plans.id, p.id));
      if (status) await setStatus(p.id, status);
      this.changed();
    }

    // Labels: ShotListed's own are set and cleared; yours are left alone.
    const ours = new Set(Object.values(this.state.labels));
    const want = new Set(desiredLabels({ ...p, status: local.status ?? p.status }).map((k) => this.state.labels[k]!));
    for (const id of want) if (!c.labelPublicIds.includes(id)) await kan.addLabel(c.publicId, id).then(this.changed);
    for (const id of c.labelPublicIds) if (ours.has(id) && !want.has(id)) await kan.removeLabel(c.publicId, id).then(this.changed);

    await this.reconcileShots(p, c, last);
    await this.savePlanLink(p.id, { cardId: c.publicId, last });
  }

  /** One checklist item per shot. Ticking a Film it shot in Kan marks it filmed here, and the other way. */
  private async reconcileShots(p: PlanRow, c: Card, last: NonNullable<KanLink["last"]>): Promise<void> {
    const structure = structureOf(p.shots);
    const list = c.checklists.find((x) => x.publicId === last.checklistId);

    if (!list || last.structure !== structure) {
      if (list) await kan.deleteChecklist(list.publicId);
      last.items = {};
      last.checklistId = undefined;
      last.structure = structure;
      if (!p.shots.length) return;
      const made = await kan.addChecklist(c.publicId, SHOTS_CHECKLIST);
      last.checklistId = made.publicId;
      for (const s of p.shots) {
        const item = await kan.addItem(made.publicId, shotItemTitle(s));
        if (shotDone(s)) await kan.setItem(item.publicId, true);
        last.items[s.id] = [item.publicId, shotDone(s)];
      }
      this.changed();
      return;
    }

    const items = new Map(list.items.map((x) => [x.publicId, x]));
    const ticks = new Map<string, boolean>();
    for (const s of p.shots) {
      const [itemId, was] = last.items?.[s.id] ?? [];
      const item = itemId ? items.get(itemId) : undefined;
      if (!item) {
        last.structure = ""; // an item went missing in Kan: rebuild next time
        continue;
      }
      const done = shotDone(s);
      const w = threeWay(was, done, item.completed);
      if (w === "pull" && (s.source === "film_it" || item.completed)) {
        ticks.set(s.id, item.completed); // `last` moves on only once it's saved, below
      } else if (w !== "same") {
        // ShotListed's state, or an untick of a shot that has a clip: tick it again.
        await kan.setItem(item.publicId, done);
        this.changed();
        last.items![s.id] = [itemId!, done];
      } else last.items![s.id] = [itemId!, done];
    }

    if (ticks.size) {
      // Version-guarded: if the plan changed meanwhile, the next sync tries again.
      const shots = p.shots.map((s) => (ticks.has(s.id) ? { ...s, doneByHand: ticks.get(s.id) } : s));
      const res = await db()
        .update(plans)
        .set({ shots, version: sql`${plans.version} + 1`, updatedAt: new Date() })
        .where(and(eq(plans.id, p.id), eq(plans.version, p.version)))
        .returning({ version: plans.version });
      if (res.length) {
        for (const [id, done] of ticks) last.items![id] = [last.items![id][0], done];
        this.changed();
      }
    }
  }
}
