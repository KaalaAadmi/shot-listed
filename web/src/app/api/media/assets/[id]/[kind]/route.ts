import { authorize } from "@/lib/auth";
import { handle } from "@/lib/http";
import { proxyMedia, type MediaKind } from "@/lib/immich";

const KINDS: MediaKind[] = ["thumbnail", "preview", "video", "original"];

/** Thumbnails, previews, playable video and originals, streamed from Immich with ShotListed's key. */
export async function GET(req: Request, ctx: RouteContext<"/api/media/assets/[id]/[kind]">) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const { id, kind } = await ctx.params;
    if (!KINDS.includes(kind as MediaKind)) return new Response("Not found", { status: 404 });
    return proxyMedia(id, kind as MediaKind, req);
  });
}
