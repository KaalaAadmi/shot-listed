import { authorize } from "@/lib/auth";
import { handle } from "@/lib/http";
import { syncKan } from "@/lib/kan-sync";

/** The worker calls this every 30 seconds. 204 when Kan isn't set up (no KAN_API_KEY). */
export async function POST(req: Request) {
  return handle(async () => {
    await authorize(req, ["host"]);
    const status = await syncKan();
    return status ? Response.json(status) : new Response(null, { status: 204 });
  });
}
