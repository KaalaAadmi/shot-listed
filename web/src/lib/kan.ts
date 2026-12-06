import "server-only";
import { env } from "./env.ts";

// Kan's REST API (https://docs.kan.bn/api-reference): Bearer API key, 12-character public IDs.
// ShotListed reaches the Kan container on the shared "db" network (http://kan:3000/api/v1).

export class KanError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type KanItem = { publicId: string; title: string; completed: boolean; index: number };
export type KanChecklist = { publicId: string; name: string; index: number; items: KanItem[] };
export type KanCard = {
  publicId: string;
  title: string;
  description: string | null;
  index: number;
  dueDate: string | null;
  labelPublicIds: string[];
  checklists: KanChecklist[];
};
export type KanList = { publicId: string; name: string; index: number; cards: KanCard[] };
export type KanBoard = { publicId: string; name: string; labels: { publicId: string; name: string; colourCode: string | null }[]; lists: KanList[] };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const e = env();
  let res: Response;
  try {
    res = await fetch(`${e.KAN_URL.replace(/\/$/, "")}/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${e.KAN_API_KEY}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new KanError(502, `Kan didn't answer: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new KanError(res.status, `Kan ${res.status} on ${method} ${path}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const list = <T>(r: T[] | { results: T[] }): T[] => (Array.isArray(r) ? r : r.results);

export const kan = {
  workspaces: async () => list(await call<{ role: string; workspace: { publicId: string; name: string; slug: string } }[] | { results: { role: string; workspace: { publicId: string; name: string; slug: string } }[] }>("GET", "/workspaces")).map((w) => w.workspace),
  boards: async (workspaceId: string) => list(await call<{ publicId: string; name: string }[] | { results: { publicId: string; name: string }[] }>("GET", `/workspaces/${workspaceId}/boards`)),
  createBoard: (workspaceId: string, name: string, lists: string[]) => call<{ publicId: string }>("POST", `/workspaces/${workspaceId}/boards`, { name, lists, labels: [] }),
  board: (boardId: string) => call<KanBoard>("GET", `/boards/${boardId}`),
  createList: (boardId: string, name: string) => call<{ publicId: string }>("POST", "/lists", { name, boardPublicId: boardId }),
  createLabel: (boardId: string, name: string, colourCode: string) => call<{ publicId: string }>("POST", "/labels", { name, boardPublicId: boardId, colourCode }),
  createCard: (c: { title: string; description: string; listPublicId: string; labelPublicIds: string[]; dueDate?: string | null }) =>
    call<KanCard & { labels?: { publicId: string }[] }>("POST", "/cards", { ...c, memberPublicIds: [], position: "end" }),
  updateCard: (cardId: string, patch: { title?: string; description?: string; listPublicId?: string; dueDate?: string | null }) => call<unknown>("PATCH", `/cards/${cardId}`, patch),
  archiveCard: (cardId: string) => call<unknown>("POST", `/cards/${cardId}/archive`),
  addLabel: (cardId: string, labelId: string) => call<unknown>("PUT", `/cards/${cardId}/labels/${labelId}`),
  removeLabel: (cardId: string, labelId: string) => call<unknown>("DELETE", `/cards/${cardId}/labels/${labelId}`),
  addChecklist: (cardId: string, name: string) => call<{ publicId: string }>("POST", `/cards/${cardId}/checklists`, { name }),
  deleteChecklist: (checklistId: string) => call<unknown>("DELETE", `/checklists/${checklistId}`),
  addItem: (checklistId: string, title: string) => call<{ publicId: string }>("POST", `/checklists/${checklistId}/items`, { title }),
  setItem: (itemId: string, completed: boolean) => call<unknown>("PATCH", `/checklists/items/${itemId}`, { completed }),
};
