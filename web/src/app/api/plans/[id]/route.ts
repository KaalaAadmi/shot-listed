import { z } from "zod";
import { authorize } from "@/lib/auth";
import { handle, readJson } from "@/lib/http";
import { numbersSchema } from "@/lib/plan-rules.ts";
import { getPlan, markPosted, setStatus, updateDetails } from "@/lib/plans";

export async function GET(req: Request, ctx: RouteContext<"/api/plans/[id]">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    return Response.json(await getPlan((await ctx.params).id));
  });
}

const body = z.object({
  status: z.enum(["planned", "filming", "editing", "ready", "posted", "skipped"]).optional(),
  numbers: numbersSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(5000).optional(),
  dueDate: z.string().datetime({ offset: true }).nullable().optional(),
});

/**
 * Moves the plan to another board column (Posted can carry the numbers you typed), or changes its
 * title, notes or post-by date. All of these also change on the Kan card.
 */
export async function PATCH(req: Request, ctx: RouteContext<"/api/plans/[id]">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const { status, numbers, title, notes, dueDate } = await readJson(req, body);
    const { id } = await ctx.params;
    if (title !== undefined || notes !== undefined || dueDate !== undefined) await updateDetails(id, { title, notes, dueDate });
    if (status === "posted") await markPosted(id, numbers ?? {});
    else if (status) await setStatus(id, status);
    return new Response(null, { status: 204 });
  });
}
