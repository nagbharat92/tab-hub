import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const media = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock("../../src/media", () => ({
  getImageIds: async () => [],
  getImage: async () => undefined,
  putImage: (...args: unknown[]) => media.put(...args),
  withCardMediaLock: async (_id: string, operation: () => Promise<unknown>) => operation(),
}));
vi.mock("../../src/screenshot-image", () => ({ isUsableThumbnail: async () => true }));
import { kickQueue, resumeScreenshotQueue } from "../../src/screenshots";

let saved: Record<string, any>;
let failStatusWrites: boolean;
let statusWrites: number;
let captures: number;
const url = "https://reference.org/queue";
const listen = () => ({ addListener: vi.fn(), removeListener: vi.fn() });

beforeEach(() => {
  vi.useFakeTimers();
  failStatusWrites = false;
  statusWrites = captures = 0;
  saved = {
    "screenshot:backfill:version": 2,
    "card:queued": { id: "queued", url, groupId: "group", savedAt: 100, order: 3 },
    "screenshot:job:queued": {
      cardId: "queued", url, kind: "capture", tabId: 10, windowId: 1, groupId: -1,
      browserSessionId: "unit-session", closeOnDone: true, attempts: 0, createdAt: Date.now(), nextAttemptAt: Date.now(),
    },
  };
  const locks = new Set<string>();
  vi.stubGlobal("navigator", { locks: { request: async (name: string, options: { ifAvailable?: boolean }, operation: (lock: object | null) => Promise<unknown>) => {
    if (options.ifAvailable && locks.has(name)) return operation(null);
    locks.add(name);
    try { return await operation({}); } finally { locks.delete(name); }
  } } });
  const get = async (keys: string | string[] | null) => keys === null ? { ...saved } :
    Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, saved[key]]));
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get,
        set: async (updates: Record<string, unknown>) => {
          if (Object.keys(updates).some(key => key.startsWith("screenshot:status:"))) {
            statusWrites++;
            if (failStatusWrites) throw new Error("Status writer unavailable");
          }
          Object.assign(saved, updates);
        },
        remove: async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) delete saved[key]; },
      },
      session: { get: async () => ({ "screenshot:browser-session": "unit-session" }), set: vi.fn() },
      onChanged: listen(),
    },
    tabs: {
      get: async () => ({ id: 10, url, windowId: 1, groupId: -1, active: false, status: "complete" }),
      remove: vi.fn(), onActivated: listen(), onRemoved: listen(),
    },
    alarms: { create: vi.fn(), clear: vi.fn() },
    debugger: {
      attach: vi.fn().mockResolvedValue(undefined), detach: vi.fn().mockResolvedValue(undefined),
      sendCommand: async (_target: object, method: string) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { url } } };
        if (method === "Runtime.evaluate") return { result: { value: true } };
        if (method === "Page.captureScreenshot") { captures++; return { data: btoa("screenshot") }; }
        return {};
      },
    },
  });
  media.put.mockReset().mockRejectedValue(new Error("Image writer unavailable"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("finite thumbnail queue failures", () => {
  it("stops media writer failures after two original attempts rather than retaining a hot due job", async () => {
    resumeScreenshotQueue();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(captures).toBe(2);
    expect(media.put).toHaveBeenCalledTimes(2);
    expect(saved["screenshot:job:queued"]).toBeUndefined();
    expect(saved["screenshot:status:queued"]).toMatchObject({ state: "failed" });
    expect(saved["card:queued"]).toMatchObject({ savedAt: 100, order: 3 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(captures).toBe(2);
  });

  it("retains explicit unknown intent if status persistence fails but never loops website captures", async () => {
    failStatusWrites = true;
    kickQueue();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved["screenshot:job:queued"]).toBeDefined();
    expect(saved["screenshot:status:queued"]).toBeUndefined();
    expect(captures).toBe(0);
    expect(statusWrites).toBeLessThan(10);
    failStatusWrites = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saved["screenshot:job:queued"]).toBeUndefined();
    expect(saved["screenshot:status:queued"]).toMatchObject({ state: "failed" });
    expect(captures).toBe(0);
  });
});
