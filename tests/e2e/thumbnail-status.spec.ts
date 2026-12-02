import { expect, test, type Page } from "@playwright/test";
import { createServer, type ServerResponse } from "node:http";
import { launch, newProfile, removeProfile } from "./helpers";

async function startThumbnailFixture() {
  let slowResponse: ServerResponse | undefined;
  let imageResponse: ServerResponse | undefined;
  const visits: string[] = [];
  const rendered = `<style>body{margin:0;background:rgb(14,45,78);color:white;font:32px sans-serif}
    h1{padding:40px}img{width:320px;height:160px}</style><h1>Rendered reference</h1>
    <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='160'%3E%3Crect width='160' height='160' fill='orange'/%3E%3Crect x='160' width='160' height='160' fill='cyan'/%3E%3C/svg%3E">`;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://fixture.local").pathname;
    visits.push(path);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    if (path === "/delayed-image.svg") {
      response.setHeader("Content-Type", "image/svg+xml");
      imageResponse = response;
      return;
    }
    if (path === "/waiting-visible-image") {
      response.end(`<!doctype html><title>Waiting image</title><style>body{background:rgb(14,45,78);color:white}
        img{width:320px;height:160px}</style><h1>A ready heading is not enough</h1><img src="/delayed-image.svg">`);
      return;
    }
    if (path === "/slow-render") {
      response.write("<!doctype html><html><head><title>Loading reference</title></head><body>");
      slowResponse = response;
      return;
    }
    if (path === "/attachment") {
      response.setHeader("Content-Disposition", 'attachment; filename="fixture.html"');
      response.end("<h1>Do not download</h1>");
      return;
    }
    response.end(`<!doctype html><title>Reference</title>${rendered}`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Thumbnail fixture failed to start.");
  return {
    base: `http://127.0.0.1:${address.port}`,
    visits,
    release: () => slowResponse?.end(`${rendered}<script>globalThis.fixtureRuns=(globalThis.fixtureRuns||0)+1</script></body></html>`),
    releaseImage: () => imageResponse?.end(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
      <rect width="160" height="160" fill="orange"/><rect x="160" width="160" height="160" fill="cyan"/></svg>`),
    close: async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); },
  };
}

const records = (page: Page) => page.evaluate(() => chrome.storage.local.get(null));
const state = (page: Page, id: string) => page.evaluate(id => chrome.storage.local.get(`screenshot:status:${id}`)
  .then(saved => saved[`screenshot:status:${id}`]), id);

async function image(page: Page, id: string) {
  return page.evaluate(id => new Promise<{ size: number; type?: string; width?: number; height?: number; corner?: number[] }>((resolve, reject) => {
    const open = indexedDB.open("tab-hub-media", 1);
    open.onsuccess = () => {
      const database = open.result;
      const request = database.transaction("images", "readonly").objectStore("images").get(id);
      request.onsuccess = () => {
        database.close();
        const blob = request.result as Blob | undefined;
        if (!blob) { resolve({ size: 0 }); return; }
        void createImageBitmap(blob).then(bitmap => {
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d")!;
          context.drawImage(bitmap, 0, 0);
          resolve({ size: blob.size, type: blob.type, width: bitmap.width, height: bitmap.height,
            corner: [...context.getImageData(0, 0, 1, 1).data].slice(0, 3) });
          bitmap.close();
        }, reject);
      };
      request.onerror = () => { database.close(); reject(request.error); };
    };
    open.onerror = () => reject(open.error);
  }), id);
}

async function seed(page: Page, id: string, url: string) {
  return page.evaluate(async ({ id, url }) => {
    const now = Date.now();
    const card = { id, groupId: id, url, title: id, site: "127.0.0.1", savedAt: now, order: 7, note: "Unchanged" };
    await chrome.storage.local.set({
      [`group:${id}`]: { id, name: "References", color: "grey", kind: "single", savedAt: now, cardIds: [id] },
      [`card:${id}`]: card,
    });
    return card;
  }, { id, url });
}

test("a loading original stays pending until its rendered document can produce a valid JPEG", async () => {
  test.setTimeout(40_000);
  const fixture = await startThumbnailFixture();
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/slow-render");
    if (source.id === undefined) throw new Error("No original tab.");
    await expect.poll(() => fixture.visits.includes("/slow-render")).toBe(true);
    await opened.worker.evaluate(sourceId => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      Object.assign(globalThis, { thumbnailSourceReady: undefined });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        if (method === "Page.captureScreenshot" && target.tabId === sourceId) {
          const observed = await original(target, "Runtime.evaluate", {
            expression: "({ready:document.readyState,runs:globalThis.fixtureRuns,scrollX,scrollY,imagesReady:[...document.images].every(image=>image.complete&&image.naturalWidth>1)})",
            returnByValue: true,
          }) as { result: { value: unknown } };
          Object.assign(globalThis, { thumbnailSourceReady: observed.result.value });
        }
        return original(target, method, params);
      } });
    }, source.id);
    expect(await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), source.id))
      .toMatchObject({ ok: true, result: { saved: 1, queued: 1 } });
    const saved = await records(hub);
    const [card] = Object.entries(saved).filter(([key]) => key.startsWith("card:")).map(([, card]) => card);
    expect(card).toBeDefined();
    await expect.poll(() => state(hub, card.id)).toMatchObject({ state: "pending" });
    expect((await records(hub))[`screenshot:job:${card.id}`]).toBeDefined();
    expect(await image(hub, card.id)).toEqual({ size: 0 });
    const activeBefore = await opened.worker.evaluate(() => chrome.tabs.query({ active: true }).then(tabs => tabs.map(tab => tab.id)));
    fixture.release();
    await expect.poll(() => state(hub, card.id), { timeout: 20_000 }).toMatchObject({ state: "captured" });
    await expect.poll(() => records(hub).then(saved => saved[`screenshot:job:${card.id}`])).toBeUndefined();
    const shot = await image(hub, card.id);
    expect(shot.type).toBe("image/jpeg");
    expect(shot.width).toBeGreaterThan(500);
    expect(shot.height).toBeGreaterThan(100);
    expect(shot.corner?.[0]).toBeCloseTo(14, -1);
    expect(shot.corner?.[1]).toBeCloseTo(45, -1);
    expect(shot.corner?.[2]).toBeCloseTo(78, -1);
    expect(await opened.worker.evaluate(() => Reflect.get(globalThis, "thumbnailSourceReady")))
      .toEqual({ ready: "complete", runs: 1, scrollX: 0, scrollY: 0, imagesReady: true });
    expect((await records(hub))[`card:${card.id}`]).toEqual(card);
    expect(await opened.worker.evaluate(() => chrome.tabs.query({ active: true }).then(tabs => tabs.map(tab => tab.id)))).toEqual(activeBefore);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("an interactive document stays pending while its visible image is still loading", async () => {
  test.setTimeout(35_000);
  const fixture = await startThumbnailFixture();
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/waiting-visible-image");
    if (source.id === undefined) throw new Error("No original tab.");
    await expect.poll(() => fixture.visits.includes("/delayed-image.svg")).toBe(true);
    await opened.worker.evaluate(sourceId => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      Object.assign(globalThis, { delayedImageShots: 0 });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        if (method === "Page.captureScreenshot" && target.tabId === sourceId) {
          Object.assign(globalThis, { delayedImageShots: Reflect.get(globalThis, "delayedImageShots") + 1 });
        }
        return original(target, method, params);
      } });
    }, source.id);
    await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), source.id);
    const [card] = Object.entries(await records(hub)).filter(([key]) => key.startsWith("card:")).map(([, card]) => card);
    await hub.waitForTimeout(1800);
    expect(await state(hub, card.id)).toMatchObject({ state: "pending" });
    expect(await opened.worker.evaluate(() => Reflect.get(globalThis, "delayedImageShots"))).toBe(0);
    fixture.releaseImage();
    await expect.poll(() => state(hub, card.id), { timeout: 15_000 }).toMatchObject({ state: "captured" });
    expect((await image(hub, card.id)).type).toBe("image/jpeg");
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("policy-denied capture stops with a URL-free reason and explicit backfill can retry it", async () => {
  const fixture = await startThumbnailFixture();
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/reference");
    if (source.id === undefined) throw new Error("No original tab.");
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.attach.bind(chrome.debugger);
      Object.assign(globalThis, { allowThumbnailAttach: false });
      Object.defineProperty(chrome.debugger, "attach", { configurable: true, value: (
        target: chrome.debugger.Debuggee, version: string,
      ) => Reflect.get(globalThis, "allowThumbnailAttach") ? original(target, version) :
        Promise.reject(new Error("Browser policy denied capture of a private source address")) });
    });
    await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), source.id);
    const saved = await records(hub);
    const [card] = Object.entries(saved).filter(([key]) => key.startsWith("card:")).map(([, card]) => card);
    await expect.poll(() => state(hub, card.id)).toMatchObject({ state: "blocked" });
    await expect.poll(() => records(hub).then(saved => saved[`screenshot:job:${card.id}`])).toBeUndefined();
    expect((await state(hub, card.id)).error).toContain("Browser policy");
    expect((await state(hub, card.id)).error).not.toContain("private");
    expect((await state(hub, card.id)).error).not.toContain(fixture.base);
    expect(await image(hub, card.id)).toEqual({ size: 0 });
    expect((await records(hub))[`card:${card.id}`]).toEqual(card);
    await opened.worker.evaluate(() => Object.assign(globalThis, { allowThumbnailAttach: true }));
    expect(await hub.evaluate(id => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: [id] }), card.id))
      .toMatchObject({ ok: true, result: 1 });
    await expect.poll(() => state(hub, card.id), { timeout: 20_000 }).toMatchObject({ state: "captured" });
    expect((await image(hub, card.id)).type).toBe("image/jpeg");
    expect((await records(hub))[`card:${card.id}`]).toEqual(card);
    expect(Object.keys(await records(hub)).filter(key => key.startsWith("card:"))).toHaveLength(1);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("a one-pixel capture is rejected finitely and never reported as captured", async () => {
  const fixture = await startThumbnailFixture();
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const pixel = await hub.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      return canvas.toDataURL("image/jpeg").split(",")[1]!;
    });
    await opened.worker.evaluate(data => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      Object.assign(globalThis, { invalidThumbnailShots: 0 });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        if (method === "Page.captureScreenshot") {
          Object.assign(globalThis, { invalidThumbnailShots: Reflect.get(globalThis, "invalidThumbnailShots") + 1 });
          return { data };
        }
        return original(target, method, params);
      } });
    }, pixel);
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/reference");
    await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), source.id!);
    const [card] = Object.entries(await records(hub)).filter(([key]) => key.startsWith("card:")).map(([, card]) => card);
    await expect.poll(() => state(hub, card.id), { timeout: 20_000 }).toMatchObject({ state: "failed" });
    expect((await records(hub))[`screenshot:job:${card.id}`]).toBeUndefined();
    expect(await image(hub, card.id)).toEqual({ size: 0 });
    expect(await opened.worker.evaluate(() => Reflect.get(globalThis, "invalidThumbnailShots"))).toBe(2);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("v1-completed upgrade revisits missing and invalid images once, preserving usable legacy bytes", async () => {
  test.setTimeout(60_000);
  const fixture = await startThumbnailFixture();
  const profile = await newProfile();
  let opened = await launch(profile);
  try {
    let hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    const before = new Map<string, unknown>();
    for (const id of ["missing", "pixel", "legacy", "download"]) before.set(id, await seed(hub, id,
      fixture.base + (id === "download" ? "/attachment" : `/reference-${id}`)));
    await hub.evaluate(async () => {
      await chrome.storage.local.set({ "screenshot:backfill:version": 1 });
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "purple"; context.fillRect(0, 0, 32, 32);
      const legacy = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), "image/png"));
      canvas.width = canvas.height = 1;
      const pixel = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), "image/png"));
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("tab-hub-media", 1);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction("images", "readwrite");
          transaction.objectStore("images").put(legacy, "legacy");
          transaction.objectStore("images").put(pixel, "pixel");
          transaction.oncomplete = () => { database.close(); resolve(); };
          transaction.onerror = () => { database.close(); reject(transaction.error); };
        };
        open.onerror = () => reject(open.error);
      });
    });
    const legacy = await image(hub, "legacy");
    await opened.context.close();
    opened = await launch(profile);
    hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    for (const id of ["missing", "pixel"]) {
      await expect.poll(() => state(hub, id), { timeout: 20_000 }).toMatchObject({ state: "captured" });
      expect((await image(hub, id)).width).toBeGreaterThan(500);
    }
    await expect.poll(() => state(hub, "download")).toMatchObject({ state: "blocked" });
    await expect.poll(() => records(hub).then(saved => Object.keys(saved).filter(key => key.startsWith("screenshot:job:")).length)).toBe(0);
    expect((await records(hub))["screenshot:backfill:version"]).toBe(2);
    expect(await image(hub, "legacy")).toEqual(legacy);
    expect(await state(hub, "legacy")).toBeUndefined();
    for (const [id, card] of before) expect((await records(hub))[`card:${id}`]).toEqual(card);
    const visits = [...fixture.visits];
    await opened.context.close();
    opened = await launch(profile);
    hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await hub.waitForTimeout(500);
    expect(fixture.visits).toEqual(visits);
    expect((await state(hub, "download")).state).toBe("blocked");
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("deleting an original while capture is pending leaves no image, job or success status", async () => {
  const fixture = await startThumbnailFixture();
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      let release = () => {};
      Object.assign(globalThis, { deletionThumbnailStarted: false, releaseDeletionThumbnail: () => release() });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        if (method === "Page.captureScreenshot") {
          Object.assign(globalThis, { deletionThumbnailStarted: true });
          await new Promise<void>(resolve => { release = resolve; });
        }
        return original(target, method, params);
      } });
    });
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/reference");
    await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), source.id!);
    await expect.poll(() => opened.worker.evaluate(() => Reflect.get(globalThis, "deletionThumbnailStarted"))).toBe(true);
    const [card] = Object.entries(await records(hub)).filter(([key]) => key.startsWith("card:")).map(([, card]) => card);
    await hub.evaluate(({ id, groupId }) => chrome.storage.local.remove([`card:${id}`, `group:${groupId}`]),
      { id: card.id, groupId: card.groupId });
    await opened.worker.evaluate(() => Reflect.get(globalThis, "releaseDeletionThumbnail")());
    await expect.poll(() => records(hub).then(saved => saved[`screenshot:job:${card.id}`])).toBeUndefined();
    expect(await image(hub, card.id)).toEqual({ size: 0 });
    expect(await state(hub, card.id)).toBeUndefined();
    expect(await opened.worker.evaluate(id => chrome.tabs.get(id).then(tab => tab.id), source.id!)).toBe(source.id);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});
