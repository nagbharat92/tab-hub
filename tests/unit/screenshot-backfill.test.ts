import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedCard } from "../../src/types";

const media = vi.hoisted(() => new Map<string, Blob>());
vi.mock("../../src/media", () => ({
  getImageIds: async () => [...media.keys()],
  getImage: async (id: string) => media.get(id),
  putImage: async (id: string, blob: Blob) => { media.set(id, blob); },
  withCardMediaLock: async (_id: string, operation: () => Promise<unknown>) => operation(),
}));
vi.mock("../../src/screenshot-image", () => ({ isUsableThumbnail: async (blob: Blob) => blob.size > 1 }));

import { enqueueBackfill, enqueueBackfillForCards } from "../../src/screenshots";

let saved: Record<string, any>;
const card = (id: string, url = `https://reference.org/${id}`): SavedCard =>
  ({ id, groupId: id, url, title: id, site: "reference.org", savedAt: 100, order: 7, note: "Keep" });

beforeEach(() => {
  saved = {};
  media.clear();
  vi.stubGlobal("navigator", { locks: { request: async (name: string, _options: object, operation: () => Promise<unknown>) =>
    name === "tab-hub-screenshot-queue" ? undefined : operation() } });
  vi.stubGlobal("chrome", {
    storage: { local: {
      get: async (keys: string | string[] | null) => keys === null ? { ...saved } :
        Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, saved[key]])),
      set: async (updates: Record<string, unknown>) => { Object.assign(saved, updates); },
    } },
    alarms: { create: vi.fn(), clear: vi.fn() },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("versioned screenshot recovery", () => {
  it("rescans a completed v1 for every missing/invalid image without changing saved metadata", async () => {
    saved["screenshot:backfill:version"] = 1;
    const original: Record<string, SavedCard> = {};
    for (let i = 0; i < 55; i++) {
      const value = card(`c${i}`);
      original[`card:${value.id}`] = value;
    }
    Object.assign(saved, original, {
      "card:legacy": card("legacy"), "card:invalid": card("invalid"),
      "card:restricted": card("restricted", "chrome://settings"),
    });
    const legacy = new Blob(["legacy"]);
    media.set("legacy", legacy);
    media.set("invalid", new Blob(["x"]));
    expect(await enqueueBackfill()).toBe(56);
    expect(saved["screenshot:backfill:version"]).toBe(2);
    for (const [key, value] of Object.entries(original)) {
      expect(saved[key]).toEqual(value);
      expect(saved[`screenshot:job:${value.id}`]).toMatchObject({ cardId: value.id, kind: "backfill" });
      expect(saved[`screenshot:status:${value.id}`]).toMatchObject({ state: "pending" });
    }
    expect(saved["screenshot:job:legacy"]).toBeUndefined();
    expect(saved["screenshot:status:legacy"]).toBeUndefined();
    expect(media.get("legacy")).toBe(legacy);
    expect(saved["screenshot:status:restricted"]).toMatchObject({ state: "blocked" });
    delete saved["screenshot:job:c0"];
    saved["screenshot:status:c0"] = { state: "failed", updatedAt: Date.now() };
    expect(await enqueueBackfill()).toBe(0);
    expect(saved["screenshot:job:c0"]).toBeUndefined();
  });

  it("allows an explicitly requested stopped thumbnail to retry, keeping fallback bytes until capture", async () => {
    saved["card:stopped"] = card("stopped");
    saved["screenshot:status:stopped"] = { state: "failed", updatedAt: 1, error: "Failed" };
    const fallback = new Blob(["old-og-image"]);
    media.set("stopped", fallback);
    expect(await enqueueBackfillForCards(["stopped", "stopped", "deleted"])).toBe(1);
    expect(saved["screenshot:status:stopped"]).toMatchObject({ state: "pending" });
    expect(media.get("stopped")).toBe(fallback);
    expect(saved["screenshot:job:deleted"]).toBeUndefined();
    expect(await enqueueBackfillForCards(["stopped"])).toBe(0);
  });

  it("does not replace a source capture job or crawl hidden, archived or reserved references", async () => {
    for (const id of ["source", "hidden", "archived", "reserved"]) saved[`card:${id}`] = card(id);
    const source = { cardId: "source", kind: "capture", attempts: 0, url: card("source").url };
    saved["screenshot:job:source"] = source;
    saved["page:hidden:hidden"] = true;
    saved["archive:card:archived"] = { archivedAt: 20 };
    saved["card:reserved"] = card("reserved", "https://frozen.example/page");
    expect(await enqueueBackfillForCards(["source", "hidden", "archived", "reserved"])).toBe(0);
    expect(saved["screenshot:job:source"]).toBe(source);
    for (const id of ["hidden", "archived", "reserved"]) expect(saved[`screenshot:job:${id}`]).toBeUndefined();
    expect(saved["screenshot:status:archived"]).toMatchObject({ state: "blocked" });
    expect(saved["screenshot:status:reserved"]).toMatchObject({ state: "blocked" });
  });
});
