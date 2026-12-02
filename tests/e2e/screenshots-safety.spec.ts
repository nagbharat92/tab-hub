import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { zipSync, strToU8 } from "fflate";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launch, newProfile, removeProfile, importBackupInHub } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

async function seed(page: Page, id: string, url: string) {
  await page.evaluate(({ id, url }) => {
    const now = Date.now();
    return chrome.storage.local.set({
      [`group:${id}`]: { id, name: "References", color: "grey", kind: "single", savedAt: now, cardIds: [id] },
      [`card:${id}`]: { id, groupId: id, url, title: id, site: "127.0.0.1", savedAt: now, order: 0, note: "" },
    });
  }, { id, url });
}

async function imageSize(page: Page, id: string) {
  return page.evaluate(id => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("tab-hub-media", 1);
    open.onsuccess = () => {
      const database = open.result;
      const request = database.transaction("images", "readonly").objectStore("images").get(id);
      request.onsuccess = () => { database.close(); resolve((request.result as Blob | undefined)?.size ?? 0); };
      request.onerror = () => { database.close(); reject(request.error); };
    };
    open.onerror = () => reject(open.error);
  }), id);
}

function observeDownloads(context: BrowserContext) {
  const downloads: string[] = [];
  for (const page of context.pages()) page.on("download", download => downloads.push(download.url()));
  context.on("page", page => page.on("download", download => downloads.push(download.url())));
  return downloads;
}

test("unknown MIME, frame and script download vectors are denied; redirected helpers are cleaned", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    const downloads = observeDownloads(opened.context);
    await seed(page, "unknown", fixture.base + "/missing-mime-download");
    await seed(page, "redirect", fixture.base + "/redirect-html");
    await seed(page, "static", fixture.base + "/script-frame-download");
    expect(await page.evaluate(() => chrome.runtime.sendMessage({
      type: "backfill-cards", cardIds: ["unknown", "redirect", "static"],
    }))).toMatchObject({ ok: true, result: 3 });
    await expect.poll(() => imageSize(page, "static"), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => chrome.storage.local.get(null).then(records =>
      Object.keys(records).filter(key => key.startsWith("screenshot:job:")).length)), { timeout: 30_000 }).toBe(0);
    expect(downloads).toEqual([]);
    expect(await imageSize(page, "unknown")).toBe(0);
    expect(await imageSize(page, "redirect")).toBe(0);
    expect(await opened.worker.evaluate(base => chrome.tabs.query({}).then(tabs =>
      tabs.filter(tab => tab.url?.startsWith(base) || tab.url?.startsWith("about:blank#tab-hub-")).length), fixture.base)).toBe(0);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("a hung helper navigation has a deadline and cannot stop other screenshot jobs", async () => {
  test.setTimeout(45_000);
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "hung", fixture.base + "/never-response");
    await seed(page, "ready", fixture.base + "/no-preview");
    await page.evaluate(base => chrome.storage.local.set({ "screenshot:job:hung": {
      cardId: "hung", url: base + "/never-response", kind: "backfill",
      attempts: 2, createdAt: Date.now(), nextAttemptAt: Date.now(),
    } }), fixture.base);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["ready", "hung"] }));
    await expect.poll(() => imageSize(page, "ready")).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => chrome.storage.local.get("screenshot:job:hung")
      .then(records => records["screenshot:job:hung"])), { timeout: 30_000 }).toBeUndefined();
    expect(await opened.worker.evaluate(() => chrome.tabs.query({}).then(tabs =>
      tabs.filter(tab => tab.pendingUrl?.includes("/never-response") ||
        tab.url?.includes("/never-response") || tab.url?.startsWith("about:blank#tab-hub-")).length))).toBe(0);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("failure to persist helper ownership closes the blank tab and leaves recoverable intent", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "ownership", fixture.base + "/no-preview");
    await opened.worker.evaluate(() => {
      const original = chrome.storage.local.set.bind(chrome.storage.local);
      let failed = false;
      Object.defineProperty(chrome.storage.local, "set", { configurable: true, value: async (items: Record<string, unknown>) => {
        if (!failed && Object.values(items).some(value =>
          value !== null && typeof value === "object" && "helperTabId" in value && typeof value.helperTabId === "number")) {
          failed = true;
          Object.assign(globalThis, { ownershipFailed: true });
          throw new Error("Transient helper ownership write failure");
        }
        return original(items);
      } });
    });
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["ownership"] }));
    await expect.poll(() => opened.worker.evaluate(() => Reflect.get(globalThis, "ownershipFailed"))).toBe(true);
    await expect.poll(() => opened.worker.evaluate(() => chrome.tabs.query({}).then(tabs =>
      tabs.filter(tab => tab.url?.startsWith("about:blank#tab-hub-")).length))).toBe(0);
    await opened.worker.evaluate(() => chrome.alarms.create("tab-hub-screenshot-queue", { when: Date.now() + 100 }));
    await expect.poll(() => imageSize(page, "ownership"), { timeout: 20_000 }).toBeGreaterThan(0);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("a restored archive marker with archivedAt null remains eligible for backfill", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "restored", fixture.base + "/no-preview");
    await page.evaluate(() => chrome.storage.local.set({ "archive:card:restored": { archivedAt: null } }));
    expect(await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["restored"] })))
      .toMatchObject({ ok: true, result: 1 });
    await expect.poll(() => imageSize(page, "restored")).toBeGreaterThan(0);
    await expect(page.getByTestId("reference-card")).toHaveAttribute("data-count", "1");
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("a failed import enqueue retains durable thumbnail intent and retries without reimport", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await opened.worker.evaluate(() => {
      const original = chrome.storage.local.set.bind(chrome.storage.local);
      Object.assign(globalThis, { allowImportedJobs: false });
      Object.defineProperty(chrome.storage.local, "set", { configurable: true, value: async (items: Record<string, unknown>) => {
        if (!Reflect.get(globalThis, "allowImportedJobs") && Object.keys(items).some(key => key.startsWith("screenshot:job:"))) {
          throw new Error("Imported thumbnail jobs are temporarily unavailable");
        }
        return original(items);
      } });
    });
    const now = Date.now();
    const manifest = {
      format: "tab-hub", version: 1, exportedAt: new Date().toISOString(),
      groups: [{ id: "imported", name: "Imported", color: "grey", kind: "single", savedAt: now, cardIds: ["imported"] }],
      cards: [{ id: "imported", groupId: "imported", url: fixture.base + "/no-preview", title: "Imported", site: "127.0.0.1", savedAt: now, order: 0, note: "" }],
      notes: {}, guesses: {}, fragments: [], images: [],
    };
    const file = join(profile, "retryable-import.tabhub");
    await writeFile(file, Buffer.from(zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)) })));
    await importBackupInHub(page, file);
    await expect(page.getByRole("alert")).toContainText("References restored; thumbnail scheduling will retry");
    expect(await page.evaluate(() => chrome.storage.local.get("screenshot:backfill-intent:imported")
      .then(records => Boolean(records["screenshot:backfill-intent:imported"])))).toBe(true);
    await opened.worker.evaluate(() => {
      Object.assign(globalThis, { allowImportedJobs: true });
      return chrome.alarms.create("tab-hub-screenshot-queue", { when: Date.now() + 100 });
    });
    await expect.poll(() => imageSize(page, "imported"), { timeout: 20_000 }).toBeGreaterThan(0);
    const saved = await page.evaluate(() => chrome.storage.local.get("card:imported").then(records => records["card:imported"]));
    expect(saved).toMatchObject({ savedAt: now, order: 0 });
    await expect(page.getByTestId("reference-card")).toHaveAttribute("data-count", "1");
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("one failing worker cannot release the queue lock while another helper is still running", async () => {
  test.setTimeout(45_000);
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "fails", fixture.base + "/no-preview?fails");
    await seed(page, "busy", fixture.base + "/no-preview?busy");
    await opened.worker.evaluate(() => {
      const originalSet = chrome.storage.local.set.bind(chrome.storage.local);
      const originalSend = chrome.debugger.sendCommand.bind(chrome.debugger);
      let failOnce = true;
      let release = () => {};
      Object.assign(globalThis, { busyStarted: false, releaseBusy: () => release() });
      Object.defineProperty(chrome.storage.local, "set", { configurable: true, value: async (items: Record<string, unknown>) => {
        const job = items["screenshot:job:fails"] as { helperTabId?: number } | undefined;
        if (failOnce && job?.helperTabId !== undefined) {
          failOnce = false;
          throw new Error("One worker failed before helper ownership was stored");
        }
        return originalSet(items);
      } });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        const job = (await chrome.storage.local.get("screenshot:job:busy"))["screenshot:job:busy"];
        if (method === "Page.captureScreenshot" && target.tabId === job?.helperTabId) {
          Object.assign(globalThis, { busyStarted: true });
          await new Promise<void>(resolve => { release = resolve; });
        }
        return originalSend(target, method, params);
      } });
    });
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["fails", "busy"] }));
    await expect.poll(() => opened.worker.evaluate(() => Reflect.get(globalThis, "busyStarted"))).toBe(true);
    const helperId = await page.evaluate(() => chrome.storage.local.get("screenshot:job:busy")
      .then(records => records["screenshot:job:busy"].helperTabId as number));
    await opened.worker.evaluate(() => chrome.alarms.create("tab-hub-screenshot-queue", { when: Date.now() + 100 }));
    await page.waitForTimeout(400);
    expect(await opened.worker.evaluate(id => chrome.tabs.get(id).then(tab => tab.id), helperId)).toBe(helperId);
    expect(await page.evaluate(() => chrome.storage.local.get("screenshot:job:busy")
      .then(records => records["screenshot:job:busy"].helperTabId))).toBe(helperId);
    await opened.worker.evaluate(() => Reflect.get(globalThis, "releaseBusy")());
    await expect.poll(() => imageSize(page, "busy")).toBeGreaterThan(0);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("new thumbnail intent during a busy runner is not stranded when enqueueing initially fails", async () => {
  test.setTimeout(45_000);
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/one");
    if (source.id === undefined) throw new Error("The test source was not created.");
    await opened.worker.evaluate(sourceId => {
      const originalSet = chrome.storage.local.set.bind(chrome.storage.local);
      const originalSend = chrome.debugger.sendCommand.bind(chrome.debugger);
      let release = () => {};
      Object.assign(globalThis, { originalStarted: false, allowNewIntent: false, releaseOriginal: () => release() });
      Object.defineProperty(chrome.storage.local, "set", { configurable: true, value: async (items: Record<string, unknown>) => {
        if (!Reflect.get(globalThis, "allowNewIntent") && items["screenshot:job:arriving"]) {
          throw new Error("New thumbnail intent cannot enqueue yet");
        }
        return originalSet(items);
      } });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        if (method === "Page.captureScreenshot" && target.tabId === sourceId) {
          Object.assign(globalThis, { originalStarted: true });
          await new Promise<void>(resolve => { release = resolve; });
        }
        return originalSend(target, method, params);
      } });
    }, source.id);
    await page.evaluate(id => chrome.runtime.sendMessage({ type: "capture-tab", tabId: id }), source.id);
    await expect.poll(() => opened.worker.evaluate(() => Reflect.get(globalThis, "originalStarted"))).toBe(true);
    await seed(page, "arriving", fixture.base + "/no-preview?arriving");
    await page.evaluate(() => chrome.storage.local.set({
      "screenshot:backfill-intent:arriving": { cardId: "arriving", createdAt: Date.now() },
    }));
    expect(await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["arriving"] })))
      .toMatchObject({ ok: false });
    await opened.worker.evaluate(() => {
      Object.assign(globalThis, { allowNewIntent: true });
      Reflect.get(globalThis, "releaseOriginal")();
    });
    await expect.poll(() => imageSize(page, "arriving"), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(await page.evaluate(() => chrome.storage.local.get("screenshot:backfill-intent:arriving")
      .then(records => records["screenshot:backfill-intent:arriving"]))).toBeUndefined();
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("an adopted helper keeps the user's navigation and its pixels never become the old card thumbnail", async () => {
  test.setTimeout(45_000);
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "adopted", fixture.base + "/no-preview");
    await opened.worker.evaluate(() => {
      const original = chrome.debugger.sendCommand.bind(chrome.debugger);
      let release = () => {};
      Object.assign(globalThis, { adoptedStarted: false, releaseAdopted: () => release() });
      Object.defineProperty(chrome.debugger, "sendCommand", { configurable: true, value: async (
        target: chrome.debugger.Debuggee, method: string, params?: object,
      ) => {
        if (method === "Page.captureScreenshot") {
          Object.assign(globalThis, { adoptedStarted: true });
          await new Promise<void>(resolve => { release = resolve; });
        }
        return original(target, method, params);
      } });
    });
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["adopted"] }));
    await expect.poll(() => opened.worker.evaluate(() => Reflect.get(globalThis, "adoptedStarted"))).toBe(true);
    const helperId = await page.evaluate(() => chrome.storage.local.get("screenshot:job:adopted")
      .then(records => records["screenshot:job:adopted"].helperTabId as number));
    await opened.worker.evaluate(({ id, url }) => chrome.tabs.update(id, { active: true, url }), {
      id: helperId, url: fixture.base + "/user-reused",
    });
    await expect.poll(() => opened.worker.evaluate(id => chrome.tabs.get(id).then(tab => ({
      url: tab.url, complete: tab.status === "complete",
    })), helperId)).toEqual({ url: fixture.base + "/user-reused", complete: true });
    await opened.worker.evaluate(() => Reflect.get(globalThis, "releaseAdopted")());
    await expect.poll(() => page.evaluate(() => chrome.storage.local.get("screenshot:job:adopted")
      .then(records => records["screenshot:job:adopted"]))).toBeUndefined();
    expect(await opened.worker.evaluate(id => chrome.tabs.get(id).then(tab => tab.url), helperId))
      .toBe(fixture.base + "/user-reused");
    expect(await imageSize(page, "adopted")).toBe(0);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("a previous-browser source job cannot close a newly reused tab id", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "old-session", fixture.base + "/no-preview");
    const source = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/no-preview");
    if (source.id === undefined) throw new Error("The reused source was not created.");
    await page.evaluate(({ source, url }) => chrome.storage.local.set({ "screenshot:job:old-session": {
      cardId: "old-session", url, kind: "capture", tabId: source.id,
      windowId: source.windowId, groupId: source.groupId, browserSessionId: "previous-browser",
      closeOnDone: true, attempts: 0, createdAt: Date.now(), nextAttemptAt: Date.now(),
    } }), { source, url: fixture.base + "/no-preview" });
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["old-session"] }));
    await expect.poll(() => imageSize(page, "old-session"), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(await opened.worker.evaluate(id => chrome.tabs.get(id).then(tab => tab.id), source.id)).toBe(source.id);
    await expect(page.getByTestId("reference-card")).toHaveAttribute("data-count", "1");
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("a previous-browser helper id cannot close an unrelated inactive tab at the same URL", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, "old-helper", fixture.base + "/no-preview");
    const userTab = await opened.worker.evaluate(url => chrome.tabs.create({ url, active: false }), fixture.base + "/no-preview");
    if (userTab.id === undefined) throw new Error("The user's unrelated tab was not created.");
    await page.evaluate(({ tab, url }) => chrome.storage.local.set({ "screenshot:job:old-helper": {
      cardId: "old-helper", url, kind: "backfill", helperTabId: tab.id,
      helperToken: "previous-helper", helperBrowserSessionId: "previous-browser",
      helperWindowId: tab.windowId, helperGroupId: tab.groupId,
      attempts: 0, createdAt: Date.now(), nextAttemptAt: Date.now(),
    } }), { tab: userTab, url: fixture.base + "/no-preview" });
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "backfill-cards", cardIds: ["old-helper"] }));
    await expect.poll(() => imageSize(page, "old-helper"), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(await opened.worker.evaluate(id => chrome.tabs.get(id).then(tab => tab.id), userTab.id)).toBe(userTab.id);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});
