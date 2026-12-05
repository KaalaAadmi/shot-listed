import { z } from "zod";
import { authorize } from "@/lib/auth";
import { recordHostStep } from "@/lib/finals";
import { handle, readJson } from "@/lib/http";

const body = z.object({
  step: z.enum(["watch", "describe"]),
  status: z.enum(["running", "done", "failed"]),
  error: z.string().max(2000).optional(),
});

/** The worker moves the Captions screen's progress: frames and transcript, then the description. */
export async function POST(req: Request, ctx: RouteContext<"/api/host/finals/[id]/steps">) {
  return handle(async () => {
    await authorize(req, ["host"]);
    const { step, status, error } = await readJson(req, body);
    await recordHostStep((await ctx.params).id, step, status, error);
    return new Response(null, { status: 204 });
  });
}
