import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { assetView, durationSeconds, sizeOf, type ImmichAsset } from "../src/lib/immich-rules.ts";

describe("durationSeconds", () => {
  test("v3 milliseconds and the older text form", () => {
    assert.equal(durationSeconds(12345), 12.345);
    assert.equal(durationSeconds("0:00:12.345000"), 12.345);
    assert.equal(durationSeconds("1:02:03.5"), 3723.5);
  });

  test("photos and junk are null", () => {
    assert.equal(durationSeconds(null), null);
    assert.equal(durationSeconds(0), null);
    assert.equal(durationSeconds("0:00:00.00000"), null);
    assert.equal(durationSeconds("soon"), null);
  });
});

describe("assetView", () => {
  const video: ImmichAsset = {
    id: "0b6a3c1e-1111-4222-8333-444455556666",
    type: "VIDEO",
    originalFileName: "IMG_4410.MOV",
    originalMimeType: "video/quicktime",
    fileCreatedAt: "2026-05-01T10:00:00.000Z",
    localDateTime: "2026-05-01T11:00:00.000Z",
    duration: 8200,
    width: 1080,
    height: 1920,
  };

  test("maps Immich's record to what the browser shows", () => {
    const v = assetView(video, true);
    assert.equal(v.kind, "video");
    assert.equal(v.durationS, 8.2);
    assert.equal(v.url, `/api/media/assets/${video.id}/thumbnail`);
    assert.equal(v.takenAt, "2026-05-01T11:00:00.000Z");
    assert.equal(v.excluded, true);
  });

  test("size falls back to EXIF on older servers", () => {
    assert.deepEqual(sizeOf({ ...video, width: undefined, height: undefined, exifInfo: { exifImageWidth: 3024, exifImageHeight: 4032 } }), { width: 3024, height: 4032 });
  });
});
