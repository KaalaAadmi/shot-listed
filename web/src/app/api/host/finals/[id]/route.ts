import { authorize } from "@/lib/auth";
import { forHost } from "@/lib/finals";
import { handle } from "@/lib/http";

/** What the worker needs to describe a final cut: the Immich asset and your notes. */
export async function GET(req: Request, ctx: RouteContext<"/api/host/finals/[id]">) {
  return handle(async () => {
    await authorize(req, ["host"]);
    return Response.json(await forHost((await ctx.params).id));
  });
}
