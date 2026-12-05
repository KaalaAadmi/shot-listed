import { z } from "zod";
import { authorize } from "@/lib/auth";
import { recordDescription } from "@/lib/finals";
import { handle, readJson } from "@/lib/http";

const body = z.object({ description: z.unknown(), prompt: z.string().max(100) });

/** The worker's description of the reel (prompts/describe-reel.md). Validated here. */
export async function POST(req: Request, ctx: RouteContext<"/api/host/finals/[id]/described">) {
  return handle(async () => {
    await authorize(req, ["host"]);
    const { description, prompt } = await readJson(req, body);
    await recordDescription((await ctx.params).id, description, prompt);
    return new Response(null, { status: 204 });
  });
}
