import { test, expect, type BrowserContext } from "@playwright/test";
import { createGroup, deletePageInHub, expectPagePurged, launch, newProfile, removeProfile } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

test("an in-flight page-preview fetch cannot leave a thumbnail after permanent deletion", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    let releasePreview = () => {};
    let previewStarted = () => {};
    const waiting = new Promise<void>(resolve => { previewStarted = resolve; });
    const gate = new Promise<void>(resolve => { releasePreview = resolve; });
    await context.route("**/slow-preview.png", async route => {
      previewStarted();
      await gate;
      await route.continue();
    });
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    // A seeded page card with only an OpenGraph preview exercises the preview-fetch deletion guard
    // directly, with no screenshot queue involved (seeded cards are never captured).
    const cardId = "preview-card";
    await hub.evaluate(async ({ base, id }) => {
      const now = Date.now();
      await chrome.storage.local.set({
        "group:preview": { id: "preview", name: "Individual tabs", color: "grey", kind: "single", savedAt: now, cardIds: [id] },
        [`card:${id}`]: { id, groupId: "preview", url: `${base}/some-reference`, title: "Preview reference",
          site: "127.0.0.1", savedAt: now, order: 0, note: "", previewUrl: `${base}/slow-preview.png` }
      });
    }, { base: fixture.base, id: cardId });
    await expect(hub.getByTestId("reference-card")).toHaveCount(1);
    await waiting;
    await deletePageInHub(hub, "Preview reference");
    releasePreview();
    await expect.poll(() => fixture.previewStats().requests).toBeGreaterThanOrEqual(1);
    await expectPagePurged(hub, cardId);
    await expect.poll(() => hub.evaluate(async id => new Promise<number>((resolve, reject) => {
      const open = indexedDB.open("tab-hub-media", 1);
      open.onsuccess = () => {
        const database = open.result;
        const request = database.transaction("images", "readonly").objectStore("images").get(id);
        request.onsuccess = () => { database.close(); resolve((request.result as Blob | undefined)?.size ?? 0); };
        request.onerror = () => { database.close(); reject(request.error); };
      };
      open.onerror = () => reject(open.error);
    }), cardId)).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("a saved screenshot is removed when its card is permanently deleted", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const { groupId } = await createGroup(opened.worker, [`${fixture.base}/slow/1`], "Deferred preview");
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    expect(await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId))
      .toMatchObject({ ok: true });
    const cardId = await hub.evaluate(async () => Object.values(await chrome.storage.local.get(null))
      .find(item => item?.url?.endsWith("/slow/1"))?.id as string);
    const imageSize = (id: string) => hub.evaluate(async cardId => new Promise<number>((resolve, reject) => {
      const open = indexedDB.open("tab-hub-media", 1);
      open.onsuccess = () => {
        const database = open.result;
        const request = database.transaction("images", "readonly").objectStore("images").get(cardId);
        request.onsuccess = () => { database.close(); resolve((request.result as Blob | undefined)?.size ?? 0); };
        request.onerror = () => { database.close(); reject(request.error); };
      };
      open.onerror = () => reject(open.error);
    }), id);
    // The background screenshot is stored locally under the card id.
    await expect.poll(() => imageSize(cardId), { timeout: 20_000 }).toBeGreaterThan(0);
    // Permanently deleting the card must leave no orphan thumbnail behind.
    await deletePageInHub(hub, "Delayed image reference 1");
    await expectPagePurged(hub, cardId);
    await expect.poll(() => imageSize(cardId)).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});
