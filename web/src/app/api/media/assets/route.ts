import { z } from "zod";
import { authorize } from "@/lib/auth";
import { handle } from "@/lib/http";
import { listLibrary } from "@/lib/library";

const query = z.object({
  kind: z.enum(["photo", "video"]).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(48),
});

/** Your Immich library, newest first, or Immich's smart search when `q` is set. */
export async function GET(req: Request) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const p = query.parse(Object.fromEntries(new URL(req.url).searchParams));
    return Response.json(await listLibrary({ kind: p.kind, q: p.q || undefined, page: p.page, limit: p.limit }));
  });
}
