import { afterEach, describe, expect, it, vi } from "vitest";
import { isUsableThumbnail } from "../../src/screenshot-image";

const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 10, 0xff, 0xd9])], { type: "image/jpeg" });
const bitmap = (width = 800, height = 600) => ({ width, height, close: vi.fn() });

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("thumbnail decoding", () => {
  it("does not accept undecodable bytes, zero dimensions or one-pixel tracking images", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("Invalid image")));
    expect(await isUsableThumbnail(jpeg())).toBe(false);
    for (const dimensions of [[0, 20], [1, 1], [1, 800], [800, 1]]) {
      const decoded = bitmap(dimensions[0], dimensions[1]);
      vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(decoded));
      expect(await isUsableThumbnail(jpeg())).toBe(false);
      expect(decoded.close).toHaveBeenCalledOnce();
    }
  });

  it("accepts useful legacy or OG images without pretending they are screenshots", async () => {
    const decoded = bitmap(32, 32);
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(decoded));
    expect(await isUsableThumbnail(new Blob(["legacy"], { type: "image/png" }))).toBe(true);
    expect(decoded.close).toHaveBeenCalledOnce();
    expect(await isUsableThumbnail(new Blob(["not-jpeg"], { type: "image/jpeg" }), true)).toBe(false);
  });

  it("rejects blank full-size JPEG frames but accepts rendered pixels", async () => {
    const decoded = bitmap();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(decoded));
    const pixels = new Uint8ClampedArray(32 * 32 * 4).fill(255);
    vi.stubGlobal("OffscreenCanvas", class {
      getContext() { return { drawImage() {}, getImageData: () => ({ data: pixels }) }; }
    });
    expect(await isUsableThumbnail(jpeg(), true)).toBe(false);
    pixels[4] = 10;
    expect(await isUsableThumbnail(jpeg(), true)).toBe(true);
    expect(decoded.close).toHaveBeenCalledTimes(2);
  });

  it("bounds a hung decoder and releases a bitmap that arrives after the deadline", async () => {
    vi.useFakeTimers();
    const decoded = bitmap();
    let release = (_bitmap: typeof decoded) => {};
    vi.stubGlobal("createImageBitmap", vi.fn(() => new Promise(resolve => { release = resolve; })));
    const checking = isUsableThumbnail(jpeg());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await checking).toBe(false);
    release(decoded);
    await Promise.resolve();
    await Promise.resolve();
    expect(decoded.close).toHaveBeenCalledOnce();
  });
});
