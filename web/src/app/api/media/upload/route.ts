import { authorize, HttpError } from "@/lib/auth";
import { handle } from "@/lib/http";
import { upload } from "@/lib/library";

/**
 * For a file your phone hasn't backed up to Immich yet (or one from a laptop): the browser sends the file
 * as the raw body, ShotListed adds it to Immich and returns the asset. Headers carry the name and date.
 */
export async function POST(req: Request) {
  return handle(async () => {
    await authorize(req, ["owner"]);
    const filename = decodeURIComponent(req.headers.get("x-filename") ?? "").trim();
    if (!filename) throw new HttpError(400, "X-Filename is required");
    const lastModified = Number(req.headers.get("x-last-modified")) || null;
    const blob = await req.blob();
    if (!blob.size) throw new HttpError(400, "The file is empty");
    return Response.json({ asset: await upload(new Blob([blob], { type: req.headers.get("content-type") ?? "application/octet-stream" }), filename, lastModified) }, { status: 201 });
  });
}
