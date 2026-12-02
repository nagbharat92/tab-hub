import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cached = vi.hoisted(() => new Map<string, Blob>());
vi.mock("../../src/media", () => ({
  getImage: async (id: string) => cached.get(id),
  putImage: async (id: string, blob: Blob) => { cached.set(id, blob); },
  withCardMediaLock: async (_id: string, operation: () => Promise<unknown>) => operation(),
}));
vi.mock("../../src/screenshot-image", () => ({ isUsableThumbnail: async (blob: Blob) => blob.size > 1 }));
import { getOrCacheVisual } from "../../src/visuals";

beforeEach(() => {
  cached.clear();
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ "card:card": { id: "card" } }) } } });
});
afterEach(() => vi.unstubAllGlobals());
const response = (bytes: number[]) => new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/png" } });

describe("preview fallback validity", () => {
  it("does not permanently return a cached tracking pixel and can replace only that invalid cache", async () => {
    cached.set("card", new Blob(["x"], { type: "image/png" }));
    const fetch = vi.fn().mockResolvedValue(response([1, 2, 3, 4]));
    vi.stubGlobal("fetch", fetch);
    const visual = await getOrCacheVisual("card", "https://images.org/preview.png");
    expect(visual?.size).toBe(4);
    expect(cached.get("card")).toBe(visual);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not cache a newly downloaded tracking pixel or swallow its decode failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response([1])));
    await expect(getOrCacheVisual("card", "https://images.org/pixel.png")).rejects.toThrow("decoded");
    expect(cached.has("card")).toBe(false);
  });

  it("preserves a screenshot landing while an invalid preview replacement is in flight", async () => {
    cached.set("card", new Blob(["x"], { type: "image/png" }));
    let release = (_response: Response) => {};
    const fetch = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
    vi.stubGlobal("fetch", fetch);
    const loading = getOrCacheVisual("card", "https://images.org/preview.png");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const screenshot = new Blob(["real-screenshot"], { type: "image/jpeg" });
    cached.set("card", screenshot);
    release(response([1, 2, 3, 4]));
    expect(await loading).toBe(screenshot);
    expect(cached.get("card")).toBe(screenshot);
  });

  it("keeps useful legacy bytes and safely falls back from malformed preview URLs", async () => {
    const legacy = new Blob(["old-image"], { type: "image/png" });
    cached.set("card", legacy);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await getOrCacheVisual("card", "not a URL")).toBe(legacy);
    cached.delete("card");
    expect(await getOrCacheVisual("card", "not a URL")).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});
