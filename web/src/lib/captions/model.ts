// The model calls the app makes, behind one small interface so tests can pass stubs.
// lib/models.ts implements it for the AI box and OpenRouter.

export type ModelPart = { text: string } | { image: { mimeType: string; base64: string } };

/** Anything that can return JSON matching a schema. */
export interface JsonModel {
  /** Short name shown in the app, e.g. "AI box (qwen3-vl)". Set after a call to whichever model answered. */
  label: string;
  /** One structured call: returns parsed JSON matching `schema` (validate it anyway). */
  generateJson(args: {
    system: string;
    parts: ModelPart[];
    schema: Record<string, unknown>;
    temperature: number;
  }): Promise<unknown>;
}
