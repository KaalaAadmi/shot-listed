import { z } from "zod";
import { authorize } from "@/lib/auth";
import { handle, readJson } from "@/lib/http";
import { getItem, setExcluded } from "@/lib/library";

export async function GET(req: Request, ctx: RouteContext<"/api/media/assets/[id]">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    return Response.json({ asset: await getItem((await ctx.params).id) });
  });
}

const body = z.object({ excluded: z.boolean() });

/** Never use in plans (or allow again). Everything else about the item is edited in Immich. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/media/assets/[id]">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const { excluded } = await readJson(req, body);
    return Response.json({ asset: await setExcluded((await ctx.params).id, excluded) });
  });
}
