import { test, expect, type Page, type Locator } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { launch, newProfile, removeProfile } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

const destination = resolve(process.env.COMBINED_SCREENSHOTS || "test-results/combined-pass");

async function seed(page: Page, base: string) {
  await page.evaluate(async base => {
    const ids = ["single", "text", "region", "multi"];
    const now = Date.now();
    const cards = ids.map((id, order) => ({
      id, groupId: "combined", url: `${base}/no-preview?combined=${id}`,
      title: { single: "A saved page", text: "A useful passage", region: "The entire saved image", multi: "Two saved items" }[id],
      site: "127.0.0.1", savedAt: now - 20_000 - order * 1000, order, note: "",
    }));
    const request = indexedDB.open("tab-hub-media", 1);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onupgradeneeded = () => {
        request.result.createObjectStore("images");
        request.result.createObjectStore("fragments", { keyPath: "cardId" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const picture = async (width: number, height: number, type = "image/png") => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#355668"; context.fillRect(0, 0, width, height);
      context.fillStyle = "#ede5d9"; context.fillRect(20, 20, width - 40, height / 3);
      context.fillStyle = "#b78262"; context.fillRect(20, height * .7, width - 40, height * .25);
      context.fillStyle = "#ffffff"; context.font = "28px sans-serif";
      context.fillText("Complete reference", 25, height / 2);
      return canvas.convertToBlob({ type });
    };
    const images = await Promise.all([picture(800, 500, "image/jpeg"), picture(600, 1400), picture(700, 450, "image/jpeg")]);
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(["images", "fragments"], "readwrite");
      const imageStore = transaction.objectStore("images");
      imageStore.put(images[0], "single");
      imageStore.put(images[1], "region-mark");
      imageStore.put(images[2], "multi");
      const fragmentStore = transaction.objectStore("fragments");
      fragmentStore.put({ cardId: "text", items: [{
        id: "text-mark", cardId: "text", kind: "text", text: "Keep the fragment, not just the destination.",
        savedAt: now - 2000,
      }] });
      fragmentStore.put({ cardId: "region", items: [{
        id: "region-mark", cardId: "region", kind: "region", text: "", savedAt: now - 3000,
      }] });
      fragmentStore.put({ cardId: "multi", items: [{
        id: "multi-mark", cardId: "multi", kind: "text", text: "A second intentional save on the same page.",
        savedAt: now - 4000,
      }] });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
    await chrome.storage.local.set({
      "group:combined": { id: "combined", name: "References", kind: "group", color: "blue", savedAt: now, cardIds: ids },
      ...Object.fromEntries(cards.map(card => [`card:${card.id}`, card])),
      "page:hidden:text": true, "page:hidden:region": true,
    });
  }, base);
  await expect(page.getByTestId("reference-card")).toHaveCount(4);
  await expect.poll(() => page.locator(".standard-image").evaluateAll(elements =>
    elements.every(element => (element as HTMLImageElement).complete && (element as HTMLImageElement).naturalWidth > 0))).toBe(true);
}

const card = (page: Page, id: string) => page.getByTestId("reference-card").filter({
  has: page.locator(`[data-kind="${id === "text" || id === "multi" ? "passage" : id === "region" ? "region" : "page"}"]`),
}).filter({ hasText: id === "multi" ? "A second intentional" : id === "text" ? "Keep the fragment" :
  id === "region" ? "The entire saved image" : "A saved page" });

async function states(page: Page, button: Locator) {
  await page.mouse.move(0, 0);
  await button.evaluate(element => (element as HTMLElement).blur());
  await page.waitForTimeout(160);
  const rest = await button.evaluate(element => getComputedStyle(element).backgroundColor);
  await button.hover();
  await page.waitForTimeout(160);
  const hover = await button.evaluate(element => getComputedStyle(element).backgroundColor);
  await page.mouse.down();
  await page.waitForTimeout(160);
  const pressed = await button.evaluate(element => getComputedStyle(element).backgroundColor);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  expect(hover).not.toBe(rest);
  expect(pressed).not.toBe(hover);
  return { rest, hover, pressed };
}

test("two flat faces, accurate counts, uniform controls, and menu states in both themes", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  const fixture = await startFixtureServer();
  try {
    await mkdir(destination, { recursive: true });
    const page = await opened.context.newPage();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, fixture.base);
    for (const theme of ["light", "dark"]) for (const width of [1440, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      const label = width === 1440 ? theme : `${theme}-wide`;
      await page.goto(`chrome-extension://${opened.id}/hub.html?scoutTheme=${theme}`);
      await expect(page.getByTestId("reference-card")).toHaveCount(4);
      await page.mouse.move(0, 0);
      await expect(page.locator(".count-badge")).toHaveCount(1);
      await expect(page.locator(".count-badge")).toHaveText("2");
      await expect(page.locator(".face-standard")).toHaveCount(2);
      await expect(page.locator(".face-text")).toHaveCount(2);
      expect(await page.locator("body").evaluate(element => getComputedStyle(element).backgroundColor))
        .toBe(theme === "light" ? "rgb(236, 234, 229)" : "rgb(22, 22, 22)");
      expect(await card(page, "region").evaluate(element => getComputedStyle(element).backgroundColor))
        .toBe(theme === "light" ? "rgb(255, 255, 255)" : "rgb(38, 38, 38)");
      expect(await page.locator(".masonry-column").count()).toBe(width === 1440 ? 3 : 5);
      const initialGrid = await page.locator(".gallery-grid").boundingBox();
      const initialHeader = await page.locator(".masthead").boundingBox();
      expect(initialHeader!.x).toBe(initialGrid!.x);
      expect(initialGrid!.y - initialHeader!.y - initialHeader!.height).toBe(40);
      for (const element of await page.getByTestId("reference-card").all()) {
        expect((await element.boundingBox())!.width).toBe(260);
      }
      for (const item of await page.getByTestId("reference-card").all()) {
        expect(await item.locator("..").evaluate(element => getComputedStyle(element, "::before").content)).toBe("none");
      }
      await expect.poll(() => card(page, "region").locator("img").evaluate(element =>
        (element as HTMLImageElement).naturalHeight)).toBe(1400);
      const imageGeometry = await card(page, "region").locator("img").evaluate(element => {
        const image = element as HTMLImageElement;
        const box = image.getBoundingClientRect();
        return { natural: image.naturalWidth / image.naturalHeight, rendered: box.width / box.height };
      });
      expect(imageGeometry.rendered).toBeCloseTo(imageGeometry.natural, 3);
      expect((await card(page, "region").locator(".standard-frame").boundingBox())!.height).toBe(320);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(220);
      await page.screenshot({ path: join(destination, `flat-grid-${label}.png`) });
      await card(page, "multi").click();
      await expect(page.locator(".thread-panel")).toBeVisible();
      await expect.poll(async () => Math.round((await page.locator(".thread-panel").boundingBox())!.x)).toBe(width - 400);
      const panel = await page.locator(".thread-panel").boundingBox();
      expect(panel).toMatchObject({ x: width - 400, y: 0, width: 400, height: 1000 });
      expect(await page.locator(".thread-panel").evaluate(element => getComputedStyle(element).backgroundColor))
        .toBe(theme === "light" ? "rgb(227, 225, 219)" : "rgb(28, 28, 28)");
      expect(await page.locator(".masonry-column").count()).toBe(width === 1440 ? 3 : 5);
      expect(await card(page, "multi").evaluate(element => getComputedStyle(element, "::after").borderWidth)).toBe("2px");
      const buttons = page.locator(".panel-actions .panel-action");
      await expect(buttons).toHaveCount(3);
      const boxes = await buttons.evaluateAll(elements => elements.map(element => {
        const box = element.getBoundingClientRect();
        return { x: box.x, width: box.width, height: box.height };
      }));
      expect(boxes.map(({ width, height }) => [width, height])).toEqual([[36, 36], [36, 36], [36, 36]]);
      expect(boxes[1]!.x - boxes[0]!.x - 36).toBe(boxes[2]!.x - boxes[1]!.x - 36);
      const treatments = [];
      for (const button of await buttons.all()) treatments.push(await states(page, button));
      expect(treatments[1]).toEqual(treatments[0]);
      expect(treatments[2]).toEqual(treatments[0]);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(180);
      await page.screenshot({ path: join(destination, `flat-panel-${label}.png`) });
      await page.getByRole("button", { name: "Close panel" }).click();
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await states(page, page.getByRole("menuitemcheckbox", { name: "References", exact: true }));
      await page.getByRole("menuitemcheckbox", { name: "References", exact: true }).hover();
      await page.screenshot({ path: join(destination, `filter-hover-${label}.png`) });
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "More", exact: true }).click();
      await states(page, page.getByRole("menuitem", { name: "Export", exact: true }));
      await page.getByRole("menuitem", { name: "Import", exact: true }).hover();
      await page.screenshot({ path: join(destination, `more-hover-${label}.png`) });
      await page.keyboard.press("Escape");
      await card(page, "region").click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "View saves", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "Copy image", exact: true })).toBeVisible();
      await expect(page.locator(".card-context-menu [role=separator]")).toHaveCount(1);
      await states(page, page.getByRole("menuitem", { name: "Copy link", exact: true }));
      await page.getByRole("menuitem", { name: "Copy image", exact: true }).hover();
      await page.screenshot({ path: join(destination, `context-image-${label}.png`) });
      await page.keyboard.press("Escape");
      await expect(card(page, "region")).toBeFocused();
      await card(page, "text").click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "Copy text", exact: true })).toBeVisible();
      await page.screenshot({ path: join(destination, `context-text-${label}.png`) });
      await page.getByRole("searchbox").click();
      await expect(page.locator(".card-context-menu")).toHaveCount(0);
      await expect(page.getByRole("searchbox")).toBeFocused();
      const source = await opened.context.newPage();
      await source.goto(fixture.base + "/no-preview?popup-states");
      await opened.worker.evaluate(async address => {
        const tab = (await chrome.tabs.query({ url: address }))[0]!;
        await chrome.tabs.update(tab.id!, { active: true });
      }, source.url());
      const popup = await opened.context.newPage();
      await opened.worker.evaluate(async address => {
        const tab = (await chrome.tabs.query({ url: address }))[0]!;
        await chrome.tabs.update(tab.id!, { active: true });
      }, source.url());
      await popup.goto(`chrome-extension://${opened.id}/popup.html?scoutTheme=${theme}`);
      await expect(popup.getByRole("button", { name: /Save this tab/ })).toBeVisible();
      await states(popup, popup.getByRole("button", { name: "Open Tab Hub", exact: true }));
      await popup.getByRole("button", { name: "Open Tab Hub", exact: true }).hover();
      await popup.locator(".popup").screenshot({ path: join(destination, `popup-hover-${label}.png`) });
      await popup.close();
      await source.close();
    }
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("context menu keyboard, clipboard payloads, singleton deletion and Undo", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  const fixture = await startFixtureServer();
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, fixture.base);
    await page.evaluate(() => {
      const events: { text?: string; type?: string; size?: number }[] = [];
      Object.defineProperty(window, "combinedClipboard", { value: events });
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (text: string) => { events.push({ text }); },
        write: async (items: ClipboardItem[]) => {
          const blob = await items[0]!.getType("image/png");
          events.push({ type: blob.type, size: blob.size });
        },
      } });
    });
    const text = card(page, "text");
    await text.focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "Open in new tab" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeFocused();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => Reflect.get(window, "combinedClipboard"))).toEqual([{ text: fixture.base + "/no-preview?combined=text" }]);
    await text.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy text", exact: true }).click();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, "combinedClipboard").length)).toBe(2);
    const jpeg = page.getByTestId("reference-card").filter({ hasText: "A saved page" });
    await jpeg.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy image", exact: true }).click();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, "combinedClipboard").at(-1).type)).toBe("image/png");
    await page.evaluate(() => { navigator.clipboard.write = async () => { throw new Error("Clipboard access denied"); }; });
    await jpeg.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy image", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Could not copy the image");
    await text.focus();
    await page.keyboard.press("Delete");
    await expect(text).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(card(page, "text")).toHaveCount(1);
    await expect(page.locator(".thread-panel")).toBeHidden();
    await card(page, "region").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(card(page, "region")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo", exact: true }).first().click();
    await expect(card(page, "region")).toHaveCount(1);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("thumbnail refresh uses natural image geometry without changing save order, counts or faces", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  const fixture = await startFixtureServer();
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await seed(page, fixture.base);
    const image = card(page, "single").locator("img");
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(800);
    const oldSrc = await image.getAttribute("src");
    const before = await page.getByTestId("reference-card").evaluateAll(elements => elements.map(element => ({
      id: (element as HTMLElement).dataset.threadId, count: (element as HTMLElement).dataset.count,
      kind: element.querySelector(".thread-face")!.getAttribute("data-kind"),
    })));
    await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(150, 900);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#285d72"; context.fillRect(0, 0, 150, 900);
      const blob = await canvas.convertToBlob({ type: "image/jpeg" });
      const open = indexedDB.open("tab-hub-media", 1);
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });

      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("images", "readwrite");
        transaction.objectStore("images").put(blob, "single");
        transaction.objectStore("images").put(blob, "multi");
        transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
      });
      database.close();
      await chrome.storage.local.set({ screenshotRevision: crypto.randomUUID() });
    });
    await expect.poll(() => image.getAttribute("src")).not.toBe(oldSrc);
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalHeight)).toBe(900);
    expect(await page.getByTestId("reference-card").evaluateAll(elements => elements.map(element => ({
      id: (element as HTMLElement).dataset.threadId, count: (element as HTMLElement).dataset.count,
      kind: element.querySelector(".thread-face")!.getAttribute("data-kind"),
    })))).toEqual(before);
    const replacement = await image.evaluate(element => {
      const image = element as HTMLImageElement;
      const box = image.getBoundingClientRect();
      return { natural: image.naturalWidth / image.naturalHeight, rendered: box.width / box.height };
    });
    expect(replacement.rendered).toBeCloseTo(replacement.natural, 3);
    await expect(card(page, "multi").locator(".face-text")).toHaveCount(1);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("one real region save is one item, and newer text then region switches the flat face", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  const fixture = await startFixtureServer();
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    const source = await opened.context.newPage();
    await source.goto(fixture.base + "/huge?combined=real-region");
    const tabId = await opened.worker.evaluate(async address =>
      (await chrome.tabs.query({ url: address }))[0]!.id!, source.url());
    const crop = async () => {
      await source.bringToFront();
      expect(await page.evaluate(tabId => chrome.runtime.sendMessage({ type: "start-region", tabId }), tabId))
        .toMatchObject({ ok: true });
      await expect(source.locator("#tab-hub-region-overlay")).toBeVisible();
      await source.mouse.move(80, 150); await source.mouse.down();
      await source.mouse.move(320, 350, { steps: 10 }); await source.mouse.up();
      await expect(source.locator("#tab-hub-region-overlay")).toHaveCount(0);
    };
    await crop();
    const saved = page.getByTestId("reference-card");
    await expect(saved).toHaveCount(1);
    await expect(saved).toHaveAttribute("data-count", "1");
    await expect(saved.locator(".count-badge")).toHaveCount(0);
    const cardId = await page.evaluate(async () =>
      Object.entries(await chrome.storage.local.get(null)).find(([key]) => key.startsWith("card:"))![1].id as string);
    expect(await page.evaluate(async id => (await chrome.storage.local.get(`page:hidden:${id}`))[`page:hidden:${id}`], cardId)).toBe(true);
    expect(await page.evaluate(tabId => chrome.runtime.sendMessage({
      type: "mark-text", tabId, selectedText: "The newest intentional passage.",
    }), tabId)).toMatchObject({ ok: true });
    await expect(saved).toHaveAttribute("data-count", "2");
    await expect(saved.locator(".face-text")).toHaveCount(1);
    await crop();
    await expect(saved).toHaveAttribute("data-count", "3");
    await expect(saved.locator(".face-standard")).toHaveCount(1);
    await saved.click();
    await expect(page.locator(".thread-panel")).toBeVisible();
    await expect(page.locator(".panel-save")).toHaveCount(3);
    await page.reload();
    await expect(saved).toHaveAttribute("data-count", "3");
    await expect(page.locator(".thread-panel")).toBeHidden();
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});
