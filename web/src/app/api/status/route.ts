import { authorize } from "@/lib/auth";
import { handle } from "@/lib/http";
import { immichStatus } from "@/lib/immich";
import { kanStatus } from "@/lib/kan-sync";
import { modelStatus } from "@/lib/models";

/** For Settings: is Immich reachable, is the AI box up, which models each role uses, how the Kan sync went. */
export async function GET(req: Request) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const [immich, models, kan] = await Promise.all([immichStatus(), modelStatus(), kanStatus()]);
    return Response.json({ immich, models, kan });
  });
}
