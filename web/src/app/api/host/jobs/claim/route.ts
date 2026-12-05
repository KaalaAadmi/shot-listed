import { authorize } from "@/lib/auth";
import { cleanupIfDue } from "@/lib/db";
import { handle } from "@/lib/http";
import { claim } from "@/lib/jobs";

/** The worker asks for work every few seconds. 204 when there is none. */
export async function POST(req: Request) {
  return handle(async () => {
    await authorize(req, ["host"]);
    // The worker polls all day, so this is where old jobs, runs and stock searches get cleared.
    await cleanupIfDue().catch((err: unknown) => console.error("cleanup failed", err));
    const job = await claim();
    return job ? Response.json({ job: { id: job.id, type: job.type, payload: job.payload, runId: job.runId, attempts: job.attempts } }) : new Response(null, { status: 204 });
  });
}
