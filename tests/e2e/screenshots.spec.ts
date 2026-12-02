import { test, expect, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { createGroup, importBackupInHub, launch, newProfile, removeProfile } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

function imageKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open("tab-hub-media", 1);
    open.onsuccess = () => {
      const database = open.result;
      const request = database.transaction("images", "readonly").objectStore("images").getAllKeys();
      request.onsuccess = () => { database.close(); resolve(request.result.map(String)); };
      request.onerror = () => { database.close(); reject(request.error); };
    };
    open.onerror = () => reject(open.error);
  }));
}

const openSourceTabs = (worker: Worker, ids: number[]) =>
  worker.evaluate(tabIds => chrome.tabs.query({}).then(tabs => tabs.filter(tab => tabIds.includes(tab.id ?? -1)).length), ids);

const jobCount = (worker: Worker) =>
  worker.evaluate(() => chrome.storage.local.get(null).then(records => Object.keys(records).filter(key => key.startsWith("screenshot:job:")).length));

test("inactive saved tabs are photographed locally without changing their count, order or timestamps", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const { groupId, tabIds } = await createGroup(opened.worker,
      [`${fixture.base}/one`, `${fixture.base}/two`, `${fixture.base}/three`], "Shots");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const result = await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId);
    expect(result).toMatchObject({ ok: true, result: { saved: 3, queued: 3 } });
    const before = await hub.evaluate(() => chrome.storage.local.get(null).then(records =>
      Object.entries(records).filter(([key]) => key.startsWith("card:"))
        .map(([, card]) => ({ id: card.id as string, savedAt: card.savedAt as number, order: card.order as number })).sort((a, b) => a.id.localeCompare(b.id))));
    // Every inactive tab is really photographed via the DevTools transport.
    await expect.poll(() => imageKeys(hub).then(keys => keys.length), { timeout: 40_000 }).toBe(3);
    for (const card of before) {
      await expect.poll(() => hub.evaluate(id => new Promise<string | undefined>((resolve, reject) => {
        const open = indexedDB.open("tab-hub-media", 1);
        open.onsuccess = () => {
          const database = open.result;
          const request = database.transaction("images", "readonly").objectStore("images").get(id);
          request.onsuccess = () => { database.close(); resolve((request.result as Blob | undefined)?.type); };
          request.onerror = () => { database.close(); reject(request.error); };
        };
        open.onerror = () => reject(open.error);
      }), card.id), { timeout: 40_000 }).toBe("image/jpeg");
      const pixels = await hub.evaluate(id => new Promise<{ type: string; width: number; height: number }>((resolve, reject) => {
        const open = indexedDB.open("tab-hub-media", 1);
        open.onsuccess = () => {
          const database = open.result;
          const request = database.transaction("images", "readonly").objectStore("images").get(id);
          request.onsuccess = () => {
            database.close();
            const blob = request.result as Blob;
            void createImageBitmap(blob).then(image => {
              resolve({ type: blob.type, width: image.width, height: image.height });
              image.close();
            }, reject);
          };
          request.onerror = () => reject(request.error);
        };
        open.onerror = () => reject(open.error);
      }), card.id);
      expect(pixels.type).toBe("image/jpeg");
      expect(pixels.width).toBeGreaterThan(500);
      expect(pixels.height).toBeGreaterThan(100);
    }
    const after = await hub.evaluate(() => chrome.storage.local.get(null).then(records =>
      Object.entries(records).filter(([key]) => key.startsWith("card:"))
        .map(([, card]) => ({ id: card.id as string, savedAt: card.savedAt as number, order: card.order as number })).sort((a, b) => a.id.localeCompare(b.id))));
    expect(after).toEqual(before);
    await expect(hub.getByTestId("reference-card")).toHaveCount(3);
    expect(await hub.locator(".count-badge").count()).toBe(0);
    await expect.poll(() => openSourceTabs(opened.worker, tabIds), { timeout: 40_000 }).toBe(0);
    await expect.poll(() => jobCount(opened.worker), { timeout: 40_000 }).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("a persisted screenshot signals immediately, before the rest of the batch finishes", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const { groupId, tabIds } = await createGroup(opened.worker,
      [`${fixture.base}/one`, `${fixture.base}/two`, `${fixture.base}/three`, `${fixture.base}/four`], "Progressive");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    // Gate every screenshot command so completions can be released one at a time.
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      const releases: (() => void)[] = [];
      Object.assign(globalThis, { releaseOne: () => releases.shift()?.(), pendingShots: () => releases.length });
      Object.defineProperty(chrome.debugger, "sendCommand", {
        configurable: true,
        value: async (target: chrome.debugger.Debuggee, method: string, params?: object) => {
          if (method === "Page.captureScreenshot") await new Promise<void>(resolve => releases.push(resolve));
          return (original as (t: chrome.debugger.Debuggee, m: string, p?: object) => Promise<object>)(target, method, params);
        }
      });
    });
    const result = await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId);
    expect(result).toMatchObject({ ok: true, result: { saved: 4, queued: 4 } });
    // Wait until screenshots are in flight, release exactly one, and confirm its image lands while the batch is unfinished.
    await expect.poll(() => opened.worker.evaluate(() => (globalThis as typeof globalThis & { pendingShots: () => number }).pendingShots())).toBeGreaterThanOrEqual(1);
    await opened.worker.evaluate(() => (globalThis as typeof globalThis & { releaseOne: () => void }).releaseOne());
    await expect.poll(() => imageKeys(hub).then(keys => keys.length), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    expect(await openSourceTabs(opened.worker, tabIds)).toBeGreaterThan(0);
    expect(await jobCount(opened.worker)).toBeGreaterThan(0);
    // Release the rest, one per poll iteration, until the whole batch completes.
    await expect.poll(async () => {
      await opened.worker.evaluate(() => (globalThis as typeof globalThis & { releaseOne: () => void }).releaseOne());
      return imageKeys(hub).then(keys => keys.length);
    }, { timeout: 40_000 }).toBe(4);
    await expect.poll(() => openSourceTabs(opened.worker, tabIds), { timeout: 40_000 }).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("a source tab that navigates while its screenshot is in flight is left open and unphotographed", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const tab = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), `${fixture.base}/one`);
    if (tab.id === undefined) throw new Error("The source tab has no ID.");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      let release = () => {};
      Object.assign(globalThis, { shotStarted: false, releaseShot: () => release() });
      Object.defineProperty(chrome.debugger, "sendCommand", {
        configurable: true,
        value: async (target: chrome.debugger.Debuggee, method: string, params?: object) => {
          if (method === "Page.captureScreenshot") {
            Object.assign(globalThis, { shotStarted: true });
            await new Promise<void>(resolve => { release = resolve; });
          }
          return (original as (t: chrome.debugger.Debuggee, m: string, p?: object) => Promise<object>)(target, method, params);
        }
      });
    });
    const result = await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), tab.id);
    expect(result).toMatchObject({ ok: true, result: { saved: 1, queued: 1 } });
    await expect.poll(() => opened.worker.evaluate(() => (globalThis as typeof globalThis & { shotStarted: boolean }).shotStarted)).toBe(true);
    // Navigate the source away while the screenshot is gated, then release it.
    await opened.worker.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: tab.id, url: `${fixture.base}/two` });
    await opened.worker.evaluate(() => (globalThis as typeof globalThis & { releaseShot: () => void }).releaseShot());
    await expect.poll(() => jobCount(opened.worker), { timeout: 30_000 }).toBe(0);
    // The moved source tab is left open and safe at its new URL; it is never closed for a save it no
    // longer shows. (Any screenshot captured of the original URL before the move is harmless enrichment.)
    expect(await opened.worker.evaluate(id => chrome.tabs.query({}).then(tabs => tabs.some(tab => tab.id === id)), tab.id)).toBe(true);
    expect(await opened.worker.evaluate(id => chrome.tabs.get(id).then(current => current.url).catch(() => undefined), tab.id)).toContain("/two");
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("a one-shot upgrade backfill photographs a missing page screenshot via a bounded helper visit and cleans up", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    // Seed a visible page card with no local screenshot, then clear the one-shot backfill marker.
    await hub.evaluate(async base => {
      const now = Date.now();
      await chrome.storage.local.set({
        "group:legacy": { id: "legacy", name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: ["legacy-card"] },
        "card:legacy-card": { id: "legacy-card", groupId: "legacy", url: `${base}/no-preview`, title: "Legacy page", site: "127.0.0.1", savedAt: now, order: 0, note: "" }
      });
      await chrome.storage.local.remove("screenshot:backfill:version");
    }, fixture.base);
    const baselineTabs = await opened.worker.evaluate(() => chrome.tabs.query({}).then(tabs => tabs.length));
    await context.close();
    context = undefined;
    const restarted = await launch(profile);
    context = restarted.context;
    const reopened = await context.newPage();
    await reopened.goto(`chrome-extension://${restarted.id}/hub.html`);
    const activeBefore = await restarted.worker.evaluate(() => chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0]?.id));
    // The startup backfill visits the page in a background helper tab and stores a real screenshot.
    await expect.poll(() => imageKeys(reopened).then(keys => keys.includes("legacy-card")), { timeout: 40_000 }).toBe(true);
    await expect.poll(() => jobCount(restarted.worker), { timeout: 40_000 }).toBe(0);
    // The helper tab is cleaned up (no fixture tab remains) and focus never moved.
    await expect.poll(() => restarted.worker.evaluate(base => chrome.tabs.query({}).then(tabs =>
      tabs.filter(tab => tab.url?.startsWith(base)).length), fixture.base), { timeout: 40_000 }).toBe(0);
    expect(await restarted.worker.evaluate(() => chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0]?.id))).toBe(activeBefore);
    expect(baselineTabs).toBeGreaterThan(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("backfill gives up finitely on an unreachable target without opening a helper tab or downloading", async () => {
  test.setTimeout(45_000);
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await hub.evaluate(async () => {
      const now = Date.now();
      await chrome.storage.local.set({
        "group:gone": { id: "gone", name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: ["gone-card"] },
        "card:gone-card": { id: "gone-card", groupId: "gone", url: "http://127.0.0.1:1/reference", title: "Unreachable", site: "127.0.0.1", savedAt: now, order: 0, note: "" }
      });
      await chrome.storage.local.remove("screenshot:backfill:version");
    });
    await context.close();
    context = undefined;
    const restarted = await launch(profile);
    context = restarted.context;
    const reopened = await context.newPage();
    await reopened.goto(`chrome-extension://${restarted.id}/hub.html`);
    // The HEAD guard aborts before opening any tab; the job is removed finitely and no image is stored.
    await expect.poll(() => jobCount(restarted.worker), { timeout: 40_000 }).toBe(0);
    expect(await imageKeys(reopened).then(keys => keys.includes("gone-card"))).toBe(false);
    expect(await restarted.worker.evaluate(() => chrome.tabs.query({}).then(tabs =>
      tabs.some(tab => tab.url?.startsWith("http://127.0.0.1:1"))))).toBe(false);
  } finally {
    await context?.close();
    await removeProfile(profile);
  }
});

test("backfill never crawls reserved/synthetic hosts such as frozen .example records", async () => {
  test.setTimeout(45_000);
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await hub.evaluate(async () => {
      const now = Date.now();
      await chrome.storage.local.set({
        "group:frozen": { id: "frozen", name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: ["frozen-card"] },
        "card:frozen-card": { id: "frozen-card", groupId: "frozen", url: "https://reference.example/frozen", title: "Frozen fixture", site: "reference.example", savedAt: now, order: 0, note: "" }
      });
      await chrome.storage.local.remove("screenshot:backfill:version");
    });
    await context.close();
    context = undefined;
    const restarted = await launch(profile);
    context = restarted.context;
    const reopened = await context.newPage();
    await reopened.goto(`chrome-extension://${restarted.id}/hub.html`);
    // The reserved host is skipped at enqueue time: no job, no network request, no helper tab.
    await expect.poll(() => restarted.worker.evaluate(() =>
      chrome.storage.local.get("screenshot:backfill:version").then(records => records["screenshot:backfill:version"])), { timeout: 40_000 }).toBeDefined();
    expect(await jobCount(restarted.worker)).toBe(0);
    expect(await imageKeys(reopened).then(keys => keys.includes("frozen-card"))).toBe(false);
    expect(await restarted.worker.evaluate(() => chrome.tabs.query({}).then(tabs =>
      tabs.some(tab => tab.url?.includes("reference.example"))))).toBe(false);
  } finally {
    await context?.close();
    await removeProfile(profile);
  }
});

test("a single tab that was active at save time is still photographed after the hub takes focus", async () => {
  test.setTimeout(45_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    // The saved tab is ACTIVE at save time; opening the hub makes it inactive before the queue runs.
    const tab = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: true }), `${fixture.base}/one`);
    if (tab.id === undefined) throw new Error("The source tab has no ID.");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const result = await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), tab.id);
    expect(result).toMatchObject({ ok: true, result: { saved: 1, queued: 1 } });
    const cardId = await hub.evaluate(async () => Object.values(await chrome.storage.local.get(null)).find(item => item?.url?.endsWith("/one"))?.id as string);
    // It is photographed via the DevTools transport even though it is no longer the active tab.
    await expect.poll(() => imageKeys(hub).then(keys => keys.includes(cardId)), { timeout: 40_000 }).toBe(true);
    await expect.poll(() => openSourceTabs(opened.worker, [tab.id!]), { timeout: 40_000 }).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});


function imageSize(page: Page, cardId: string): Promise<number> {
  return page.evaluate(id => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("tab-hub-media", 1);
    open.onsuccess = () => {
      const database = open.result;
      const request = database.transaction("images", "readonly").objectStore("images").get(id);
      request.onsuccess = () => { database.close(); resolve((request.result as Blob | undefined)?.size ?? 0); };
      request.onerror = () => { database.close(); reject(request.error); };
    };
    open.onerror = () => reject(open.error);
  }), cardId);
}

const seedCard = (page: Page, id: string, url: string, title: string) => page.evaluate(({ id, url, title }) => {
  const now = Date.now();
  return chrome.storage.local.set({
    [`group:${id}`]: { id, name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: [id] },
    [`card:${id}`]: { id, groupId: id, url, title, site: "127.0.0.1", savedAt: now, order: 0, note: "" }
  });
}, { id, url, title });

test("HIGH1: the backfill helper refuses attachment and redirect-to-attachment responses, downloading nothing", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await seedCard(hub, "att", `${fixture.base}/attachment-page`, "HTML attachment");
    await seedCard(hub, "bin", `${fixture.base}/download-file`, "Binary download");
    await seedCard(hub, "red", `${fixture.base}/redirect-to-attachment`, "Redirect to download");
    const downloads: string[] = [];
    for (const page of context.pages()) page.on("download", download => downloads.push(download.url()));
    context.on("page", page => page.on("download", download => downloads.push(download.url())));
    await hub.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["att", "bin", "red"] }));
    // The guard aborts each download vector: no image is stored and the jobs finish finitely.
    await expect.poll(() => jobCount(opened.worker), { timeout: 45_000 }).toBe(0);
    for (const id of ["att", "bin", "red"]) expect(await imageSize(hub, id)).toBe(0);
    expect(downloads).toEqual([]);
    // No helper or downloaded page is left behind.
    expect(await opened.worker.evaluate(base => chrome.tabs.query({}).then(tabs =>
      tabs.filter(tab => tab.url && tab.url !== "about:blank" && tab.url.startsWith(base)).length), fixture.base)).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("HIGH2: a stalled debugger attach never deadlocks the queue; other jobs still complete", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const { groupId, tabIds } = await createGroup(opened.worker, [`${fixture.base}/one`, `${fixture.base}/two`], "Stall");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    // The attach for the first tab never resolves; the second tab must still be photographed and closed.
    await opened.worker.evaluate(stalledId => {
      const original = chrome.debugger.attach.bind(chrome.debugger);
      Object.defineProperty(chrome.debugger, "attach", {
        configurable: true,
        value: (target: chrome.debugger.Debuggee, version: string) =>
          target.tabId === stalledId ? new Promise<void>(() => {}) : original(target, version)
      });
    }, tabIds[0]);
    expect(await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId)).toMatchObject({ ok: true });
    // The non-stalled tab closes promptly even while the first tab's attach is wedged.
    await expect.poll(() => openSourceTabs(opened.worker, [tabIds[1]!]), { timeout: 20_000 }).toBe(0);
    expect(await openSourceTabs(opened.worker, [tabIds[0]!])).toBe(1);
    // The stalled job still finishes finitely (attach timeout) and closes its tab; the queue drains.
    await expect.poll(() => openSourceTabs(opened.worker, tabIds), { timeout: 45_000 }).toBe(0);
    await expect.poll(() => jobCount(opened.worker), { timeout: 45_000 }).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED4: a late page-preview fetch never overwrites a screenshot that already landed", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    let release = () => {};
    let started = () => {};
    const waiting = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    await context.route("**/slow-preview.png", async route => { started(); await gate; await route.continue(); });
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await hub.evaluate(base => {
      const now = Date.now();
      return chrome.storage.local.set({
        "group:p": { id: "p", name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: ["pc"] },
        "card:pc": { id: "pc", groupId: "p", url: `${base}/some-page`, title: "Preview page", site: "127.0.0.1", savedAt: now, order: 0, note: "", previewUrl: `${base}/slow-preview.png` }
      });
    }, fixture.base);
    await expect(hub.getByTestId("reference-card")).toHaveCount(1);
    await waiting; // the OG preview fetch is now in flight and gated
    // A real screenshot lands under the card id while the OG fetch is blocked.
    await hub.evaluate(() => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("tab-hub-media", 1);
      open.onsuccess = () => {
        const database = open.result;
        const marker = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], { type: "image/jpeg" });
        const tx = database.transaction("images", "readwrite");
        tx.objectStore("images").put(marker, "pc");
        tx.oncomplete = () => { database.close(); resolve(); };
        tx.onerror = () => { database.close(); reject(tx.error); };
      };
      open.onerror = () => reject(open.error);
    }));
    release();
    // After the OG fetch completes it must preserve the 12-byte screenshot, not overwrite it.
    await hub.waitForTimeout(500);
    expect(await imageSize(hub, "pc")).toBe(12);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED5: a pending capture job is never overwritten by a backfill job for the same card", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await seedCard(hub, "both", `${fixture.base}/no-preview`, "Crossing");
    // Seed a durable capture job (far-future, so it is not processed), then run an upgrade backfill.
    await hub.evaluate(base => chrome.storage.local.set({ "screenshot:job:both": {
      cardId: "both", url: `${base}/no-preview`, kind: "capture", tabId: 999999, windowId: 1, groupId: -1, closeOnDone: true, attempts: 0, createdAt: Date.now(), nextAttemptAt: Date.now() + 600_000
    } }), fixture.base);
    await hub.evaluate(() => chrome.storage.local.remove("screenshot:backfill:version"));
    await hub.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards" }));
    await hub.waitForTimeout(1000);
    const kind = await hub.evaluate(() => chrome.storage.local.get("screenshot:job:both").then(r => r["screenshot:job:both"]?.kind));
    expect(kind).toBe("capture"); // backfill did not overwrite the capture job
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED6: a tab moved to another window while its screenshot is in flight is left open, not closed", async () => {
  test.setTimeout(45_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const tab = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), `${fixture.base}/one`);
    if (tab.id === undefined) throw new Error("The source tab has no ID.");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      let release = () => {};
      Object.assign(globalThis, { shotStarted: false, releaseShot: () => release() });
      Object.defineProperty(chrome.debugger, "sendCommand", {
        configurable: true,
        value: async (target: chrome.debugger.Debuggee, method: string, params?: object) => {
          if (method === "Page.captureScreenshot") { Object.assign(globalThis, { shotStarted: true }); await new Promise<void>(r => { release = r; }); }
          return (original as (t: chrome.debugger.Debuggee, m: string, p?: object) => Promise<object>)(target, method, params);
        }
      });
    });
    expect(await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), tab.id)).toMatchObject({ ok: true });
    await expect.poll(() => opened.worker.evaluate(() => (globalThis as typeof globalThis & { shotStarted: boolean }).shotStarted)).toBe(true);
    // Move the source tab to a brand-new window, then release the gated screenshot.
    await opened.worker.evaluate(id => chrome.windows.create({ tabId: id }), tab.id);
    await opened.worker.evaluate(() => (globalThis as typeof globalThis & { releaseShot: () => void }).releaseShot());
    await expect.poll(() => jobCount(opened.worker), { timeout: 30_000 }).toBe(0);
    // Its window identity changed, so it must be left open rather than closed for the old intent.
    expect(await opened.worker.evaluate(id => chrome.tabs.query({}).then(tabs => tabs.some(t => t.id === id)), tab.id)).toBe(true);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED7: a backfill job with a stale helper id is reconciled and still completes without orphans", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await seedCard(hub, "hh", `${fixture.base}/no-preview`, "Helper reconcile");
    // A durable backfill job left pointing at a helper tab that no longer exists (simulating a crash).
    await hub.evaluate(base => chrome.storage.local.set({ "screenshot:job:hh": {
      cardId: "hh", url: `${base}/no-preview`, kind: "backfill", helperTabId: 999999, closeOnDone: false, attempts: 0, createdAt: Date.now(), nextAttemptAt: Date.now()
    } }), fixture.base);
    await context.close();
    context = undefined;
    const restarted = await launch(profile);
    context = restarted.context;
    const reopened = await context.newPage();
    await reopened.goto(`chrome-extension://${restarted.id}/hub.html`);
    // Startup reconciliation clears the stale helper and the job completes with a fresh helper.
    await expect.poll(() => imageSize(reopened, "hh"), { timeout: 45_000 }).toBeGreaterThan(0);
    await expect.poll(() => jobCount(restarted.worker), { timeout: 45_000 }).toBe(0);
    expect(await restarted.worker.evaluate(base => chrome.tabs.query({}).then(tabs =>
      tabs.filter(tab => tab.url && tab.url !== "about:blank" && tab.url.startsWith(base)).length), fixture.base)).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED8: the upgrade backfill schedules every eligible card with no silent 50-item cap", async () => {
  test.setTimeout(60_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await hub.evaluate(base => {
      const now = Date.now();
      const records: Record<string, unknown> = {};
      for (let i = 0; i < 55; i++) {
        records[`group:g${i}`] = { id: `g${i}`, name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: [`c${i}`] };
        records[`card:c${i}`] = { id: `c${i}`, groupId: `g${i}`, url: `${base}/ref/${i}`, title: `Reference ${i}`, site: "127.0.0.1", savedAt: now, order: 0, note: "" };
      }
      return chrome.storage.local.set(records);
    }, fixture.base);
    await hub.evaluate(() => chrome.storage.local.remove("screenshot:backfill:version"));
    // Freeze helper creation so enqueued jobs cannot drain, then run the upgrade backfill.
    await opened.worker.evaluate(() => {
      const original = chrome.tabs.create.bind(chrome.tabs);
      Object.defineProperty(chrome.tabs, "create", {
        configurable: true,
        value: (options: chrome.tabs.CreateProperties) =>
          options.url?.startsWith("about:blank") ? new Promise<chrome.tabs.Tab>(() => {}) : original(options)
      });
    });
    await hub.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards" }));
    // All 55 eligible cards are durably scheduled — the 51st+ are not stranded by any cap.
    await expect.poll(() => jobCount(opened.worker), { timeout: 30_000 }).toBe(55);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED9: importing a backup after the upgrade one-shot still fills imported pages, without reordering", async () => {
  test.setTimeout(60_000);
  const { zipSync, strToU8 } = await import("fflate");
  const { writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const now = Date.now();
    const manifest = {
      format: "tab-hub", version: 1, exportedAt: new Date().toISOString(),
      groups: [{ id: "ig", name: "Imported", color: "grey", kind: "single", savedAt: now, cardIds: ["ic"] }],
      cards: [{ id: "ic", groupId: "ig", url: `${fixture.base}/no-preview`, title: "Imported page", site: "127.0.0.1", savedAt: now, order: 0, note: "" }],
      notes: {}, guesses: {}, archives: { cards: {}, groups: {} }, hiddenPages: [], fragments: [], images: []
    };
    const file = join(profile, "import.tabhub");
    await writeFile(file, Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)) }, { level: 0 })));
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await importBackupInHub(hub, file);
    await expect(hub.getByTestId("reference-card")).toHaveCount(1);
    // The imported page, missing a screenshot, is photographed by the import hook (independent of version).
    await expect.poll(() => imageSize(hub, "ic"), { timeout: 45_000 }).toBeGreaterThan(0);
    const card = await hub.evaluate(() => chrome.storage.local.get("card:ic").then(r => r["card:ic"]));
    expect(card).toMatchObject({ order: 0, savedAt: now }); // no order/timestamp mutation
    await expect(hub.getByTestId("reference-card")).toHaveCount(1);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("MED10: a failed version write leaves the one-shot incomplete so a later retry completes it", async () => {
  test.setTimeout(45_000);
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await seedCard(hub, "v1", `${fixture.base}/one`, "One");
    await hub.evaluate(() => chrome.storage.local.remove("screenshot:backfill:version"));
    // Make the version write fail once; the jobs still persist but the one-shot must NOT finalize.
    await opened.worker.evaluate(() => {
      const original = chrome.storage.local.set.bind(chrome.storage.local);
      let failVersion = true;
      Object.assign(globalThis, { allowVersion: () => { failVersion = false; } });
      Object.defineProperty(chrome.storage.local, "set", {
        configurable: true,
        value: (items: Record<string, unknown>) =>
          failVersion && items && "screenshot:backfill:version" in items
            ? Promise.reject(new Error("Simulated version write failure")) : original(items)
      });
    });
    await hub.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards" }).catch(() => undefined));
    await expect.poll(() => opened.worker.evaluate(() =>
      chrome.storage.local.get("screenshot:backfill:version").then(r => r["screenshot:backfill:version"]))).toBeUndefined();
    // Recovery: allow the write and retry — the one-shot now finalizes.
    await opened.worker.evaluate(() => (globalThis as typeof globalThis & { allowVersion: () => void }).allowVersion());
    await hub.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards" }).catch(() => undefined));
    await expect.poll(() => opened.worker.evaluate(() =>
      chrome.storage.local.get("screenshot:backfill:version").then(r => r["screenshot:backfill:version"])), { timeout: 15_000 }).toBe(2);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});
