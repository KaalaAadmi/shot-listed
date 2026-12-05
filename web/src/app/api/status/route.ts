import { authorize } from "@/lib/auth";
import { handle } from "@/lib/http";
import { immichStatus } from "@/lib/immich";
import { modelStatus } from "@/lib/models";

/** For Settings: is Immich reachable, is the AI box up, which models each role uses. */
export async function GET(req: Request) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const [immich, models] = await Promise.all([immichStatus(), modelStatus()]);
    return Response.json({ immich, models });
  });
}
