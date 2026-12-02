import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { createGroup, deletePageInHub, expectPagePurged, launch, newProfile, removeProfile } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

async function imageSize(page: Page, cardId: string): Promise<number> {
  return page.evaluate(async id => new Promise<number>((resolve, reject) => {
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

test("a deletion during an in-flight capture screenshot never resurrects an image and leaves the source tab safe", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const { groupId, tabIds } = await createGroup(opened.worker, [`${fixture.base}/no-preview`], "Saving now");
    const originalId = tabIds[0];
    if (originalId === undefined) throw new Error("The original tab is missing.");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    // Gate the queue's DevTools screenshot command so a deletion can race it.
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      let release = () => {};
      const gate = new Promise<void>(resolve => { release = resolve; });
      Object.assign(globalThis, { screenshotStarted: false, releaseScreenshot: release });
      Object.defineProperty(chrome.debugger, "sendCommand", {
        configurable: true,
        value: async (target: chrome.debugger.Debuggee, method: string, params?: object) => {
          if (method === "Page.captureScreenshot") {
            Object.assign(globalThis, { screenshotStarted: true });
            await gate;
          }
          return (original as (t: chrome.debugger.Debuggee, m: string, p?: object) => Promise<object>)(target, method, params);
        }
      });
    });
    // The capture returns immediately after saving links; screenshots and closes run in the queue.
    const result = await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId);
    expect(result).toMatchObject({ ok: true, result: { saved: 1, queued: 1 } });
    await expect.poll(() => opened.worker.evaluate(() =>
      (globalThis as typeof globalThis & { screenshotStarted: boolean }).screenshotStarted)).toBe(true);
    const cardId = await hub.evaluate(async () => Object.values(await chrome.storage.local.get(null))
      .find(item => item?.url?.endsWith("/no-preview"))?.id as string);
    expect(cardId).toBeTruthy();
    // The original tab is still open while its screenshot is in flight.
    expect(await opened.worker.evaluate(id => chrome.tabs.query({}).then(tabs => tabs.some(tab => tab.id === id)), originalId)).toBe(true);
    // Delete the saved page concurrently and let the permanent purge complete.
    const remover = await context.newPage();
    await remover.goto(`chrome-extension://${opened.id}/hub.html`);
    await deletePageInHub(remover, "A page with no preview");
    await expectPagePurged(remover, cardId);
    // Release the gated screenshot: it must not resurrect the deleted card nor store any image.
    await opened.worker.evaluate(() =>
      (globalThis as typeof globalThis & { releaseScreenshot: () => void }).releaseScreenshot());
    await expect.poll(() => opened.worker.evaluate(() =>
      chrome.storage.local.get(null).then(records => Object.keys(records).filter(key => key.startsWith("screenshot:job:")).length)), { timeout: 30_000 }).toBe(0);
    expect(await imageSize(remover, cardId)).toBe(0);
    // The source tab was NOT closed, because its saved metadata was deleted first.
    expect(await opened.worker.evaluate(id => chrome.tabs.query({}).then(tabs => tabs.some(tab => tab.id === id)), originalId)).toBe(true);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});
