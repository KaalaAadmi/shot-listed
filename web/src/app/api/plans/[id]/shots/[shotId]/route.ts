import { z } from "zod";
import { authorize } from "@/lib/auth";
import { handle, readJson } from "@/lib/http";
import { markFilmed } from "@/lib/plans";

const body = z.object({ doneByHand: z.boolean() });

/** Tick (or untick) a Film it shot you filmed without a take going through ShotListed. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/plans/[id]/shots/[shotId]">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const { id, shotId } = await ctx.params;
    await markFilmed(id, shotId, (await readJson(req, body)).doneByHand);
    return new Response(null, { status: 204 });
  });
}
