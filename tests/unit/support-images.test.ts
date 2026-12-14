import { afterEach, describe, expect, it, vi } from "vitest";
import { isReadableImage, loadImages } from "../../src/lib/support/ai";

describe("support bot screenshots", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("only passes image types the model can read", () => {
    expect(isReadableImage("image/png")).toBe(true);
    expect(isReadableImage("image/jpeg; charset=binary")).toBe(true);
    expect(isReadableImage("image/heic")).toBe(false);
    expect(isReadableImage("video/mp4")).toBe(false);
    expect(isReadableImage(undefined)).toBe(false);
  });

  it("sends screenshots inline and skips any it can't fetch, instead of failing the answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("ok") ? new Response(new Uint8Array([1, 2, 3])) : new Response("gone", { status: 404 }),
      ),
    );
    const imgs = await loadImages([
      { url: "https://cdn.example/ok.png", contentType: "image/png" },
      { url: "https://cdn.example/expired.png", contentType: "image/png" },
      { url: "https://cdn.example/ok.heic", contentType: "image/heic" },
    ]);
    expect(imgs).toEqual([{ data: Buffer.from([1, 2, 3]).toString("base64"), mediaType: "image/png" }]);
  });
});
