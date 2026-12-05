import "server-only";
import { z } from "zod";
import { HttpError } from "./auth";
import { ImmichError } from "./immich.ts";

/** Wrap a route body so thrown HttpErrors and validation errors become clean JSON responses. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof ImmichError) {
      if (err.status === 404) return Response.json({ error: "That isn't in Immich any more" }, { status: 404 });
      console.error(err);
      return Response.json({ error: "Immich didn't answer properly. Is it running?" }, { status: 502 });
    }
    if (err instanceof z.ZodError) {
      return Response.json({ error: "Invalid request", issues: err.issues }, { status: 400 });
    }
    // Details go to the container logs, not the caller; they can include hostnames or keys.
    console.error(err);
    return Response.json({ error: "Something went wrong on the server. Check the container logs (docker logs shotlisted-web)." }, { status: 500 });
  }
}

export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
  return schema.parse(body);
}
