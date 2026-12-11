import { authorize } from "@/lib/auth";
import { handle } from "@/lib/http";
import { rerun } from "@/lib/inspirations";

export async function POST(req: Request, ctx: RouteContext<"/api/inspirations/[id]/rerun">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    await rerun((await ctx.params).id);
    return new Response(null, { status: 204 });
  });
}
