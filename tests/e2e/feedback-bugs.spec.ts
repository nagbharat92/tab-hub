import { test, expect, type Page, type Worker, type BrowserContext } from "@playwright/test";
import { resolve, join } from "node:path";
import { mkdir } from "node:fs/promises";
import { launch, newProfile, removeProfile, importBackupInHub } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

async function popupFor(context: BrowserContext, worker: Worker, id: string, tabId: number) {
  const popup = await context.newPage();
  await popup.addInitScript(tabId => {
    const original = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = query => query.active && query.currentWindow
      ? chrome.tabs.get(tabId).then(tab => [tab]) : original(query);
    window.close = () => { document.documentElement.dataset.dismissed = "true"; };
  }, tabId);
  await worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), tabId);
  await popup.goto(`chrome-extension://${id}/popup.html`);
  return popup;
}

async function storedText(page: Page) {
  return page.evaluate(async () => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open("tab-hub-media", 1);
    open.onsuccess = () => {
      const database = open.result;
      const request = database.transaction("fragments", "readonly").objectStore("fragments").getAll();
      request.onsuccess = () => {
        database.close();
        resolve(request.result.flatMap(record => record.items.map((item: { text: string }) => item.text)));
      };
      request.onerror = () => reject(request.error);
    };
    open.onerror = () => reject(open.error);
  }));
}

test("the popup detects and saves selections from a cross-origin embedded app and editable fields", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const source = await opened.context.newPage();
    await source.goto(fixture.base + "/embedded-selection");
    const embedded = source.frameLocator("iframe");
    await embedded.getByText("The selected passage lives inside a separate application frame.", { exact: true }).waitFor();
    const tabId = await opened.worker.evaluate(async address =>
      (await chrome.tabs.query({ url: address }))[0]!.id!, source.url());
    await embedded.locator("#passage").evaluate(element => {
      (element as HTMLElement).focus();
      const range = document.createRange(); range.selectNodeContents(element);
      const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    });
    const popup = await popupFor(opened.context, opened.worker, opened.id, tabId);
    const button = popup.getByRole("button", { name: /Save the text you selected/ });
    await expect(button).toBeEnabled();
    await button.click();
    await expect(popup.locator("html")).toHaveAttribute("data-dismissed", "true");
    await expect.poll(() => storedText(popup)).toEqual(["The selected passage lives inside a separate application frame."]);
    const records = await popup.evaluate(() => chrome.storage.local.get(null));
    const card = Object.entries(records).find(([key]) => key.startsWith("card:"))![1];
    expect(card.url).toBe(fixture.base + "/embedded-selection");
    expect(records[`page:hidden:${card.id}`]).toBe(true);
    await popup.close();
    await embedded.getByRole("textbox", { name: "Draft" }).evaluate(element => {
      const textarea = element as HTMLTextAreaElement;
      textarea.focus(); textarea.setSelectionRange(2, 15);
    });
    const editablePopup = await popupFor(opened.context, opened.worker, opened.id, tabId);
    await expect(editablePopup.getByRole("button", { name: /Save the text/ })).toBeEnabled();
    await editablePopup.getByRole("button", { name: /Save the text/ }).click();
    await expect.poll(() => storedText(editablePopup)).toContain("selected part");
    await editablePopup.close();
    await embedded.getByLabel("Password").evaluate(element => {
      const input = element as HTMLInputElement; input.focus(); input.select();
      getSelection()?.removeAllRanges();
    });
    const passwordPopup = await popupFor(opened.context, opened.worker, opened.id, tabId);
    await expect(passwordPopup.getByRole("button", { name: /Save the text/ })).toBeDisabled();
    await passwordPopup.close();
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("Hugging Face Space text is read from its actual cross-origin iframe", async () => {
  test.skip(!process.env.TEST_HUGGINGFACE_SELECTION, "Explicit public-page reproduction; local iframe case runs in the ordinary suite.");
  test.setTimeout(120_000);
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const source = await opened.context.newPage();
    await source.goto("https://huggingface.co/spaces/Lynote/free-ai-humanizer", { waitUntil: "domcontentloaded" });
    const embedded = source.frameLocator('iframe[src*="hf.space"]');
    const paragraph = embedded.getByText("Unlike basic spinners", { exact: false }).first();
    await expect(paragraph).toBeVisible({ timeout: 60_000 });
    await paragraph.click();
    const selected = await paragraph.evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      return selection.toString().trim();
    });
    const tabId = await opened.worker.evaluate(async address =>
      (await chrome.tabs.query({ url: address }))[0]!.id!, source.url());
    const popup = await popupFor(opened.context, opened.worker, opened.id, tabId);
    await expect(popup.getByRole("button", { name: /Save the text/ })).toBeEnabled();
    await popup.getByRole("button", { name: /Save the text/ }).click();
    await expect.poll(() => storedText(popup)).toEqual([selected]);
    expect(await popup.evaluate(async () => Object.entries(await chrome.storage.local.get(null))
      .find(([key]) => key.startsWith("card:"))![1].url)).toBe(source.url());
  } finally { await opened.context.close(); await removeProfile(profile); }
});

test("only the active iframe is read, even when another identical iframe retains a stale selection", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const source = await opened.context.newPage();
    await source.goto(fixture.base + "/two-embedded-selections");
    const first = source.frameLocator("iframe").nth(0);
    const second = source.frameLocator("iframe").nth(1);
    await first.locator("#passage").evaluate(element => {
      (element as HTMLElement).focus();
      const range = document.createRange(); range.selectNodeContents(element);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
    });
    await second.locator("#passage").evaluate(element => {
      element.textContent = "This is the current selection, not the stale first frame.";
      (element as HTMLElement).focus();
      const range = document.createRange(); range.selectNodeContents(element);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
    });
    const tabId = await opened.worker.evaluate(async address =>
      (await chrome.tabs.query({ url: address }))[0]!.id!, source.url());
    const popup = await popupFor(opened.context, opened.worker, opened.id, tabId);
    await expect(popup.getByRole("button", { name: /Save the text/ })).toBeEnabled();
    await popup.getByRole("button", { name: /Save the text/ }).click();
    await expect.poll(() => storedText(popup)).toEqual(["This is the current selection, not the stale first frame."]);
    await popup.close();
    await second.getByLabel("Password").evaluate(element => {
      const input = element as HTMLInputElement;
      input.focus(); input.select(); getSelection()?.removeAllRanges();
    });
    const passwordPopup = await popupFor(opened.context, opened.worker, opened.id, tabId);
    await expect(passwordPopup.getByRole("button", { name: /Save the text/ })).toBeDisabled();
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("images follow their natural aspect and bleed at the bottom; text padding is compact and header sticks", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  const output = resolve(process.env.FEEDBACK_SCREENSHOTS || "test-results/feedback-fixes");
  try {
    await mkdir(output, { recursive: true });
    const page = await opened.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await importBackupInHub(page, resolve("fixtures/demo-library.tabhub"));
    await expect(page.getByTestId("reference-card")).toHaveCount(18);
    for (const theme of ["light", "dark"]) {
      await page.goto(`chrome-extension://${opened.id}/hub.html?scoutTheme=${theme}`);
      await expect(page.getByTestId("reference-card")).toHaveCount(18);
      await page.evaluate(() => document.fonts.ready);
      const visual = page.locator(".face-standard.has-image").first();
      await visual.scrollIntoViewIfNeeded();
      await expect.poll(() => visual.locator("img").evaluate(element => (element as HTMLImageElement).complete)).toBe(true);
      const natural = await visual.evaluate(element => {
        const image = element.querySelector<HTMLImageElement>("img")!;
        const frame = element.querySelector<HTMLElement>(".standard-frame")!;
        const imageBox = image.getBoundingClientRect();
        const frameBox = frame.getBoundingClientRect();
        const cardBox = element.getBoundingClientRect();
        return { ratio: imageBox.width / imageBox.height, natural: image.naturalWidth / image.naturalHeight,
          imageTop: imageBox.top, frameTop: frameBox.top, frameBottom: frameBox.bottom, cardBottom: cardBox.bottom,
          frameHeight: frameBox.height, imageHeight: imageBox.height };
      });
      expect(natural.ratio).toBeCloseTo(natural.natural, 3);
      expect(natural.imageTop).toBe(natural.frameTop);
      expect(natural.frameBottom).toBeCloseTo(natural.cardBottom, 0);
      expect(natural.frameHeight).toBeCloseTo(Math.min(natural.imageHeight, 320), 0);
      const text = page.locator(".face-text").first();
      await text.scrollIntoViewIfNeeded();
      const padding = await text.evaluate(element => {
        const style = getComputedStyle(element);
        const passage = element.querySelector<HTMLElement>(".face-passage")!;
        return { sides: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
          minHeight: style.minHeight, bottom: element.getBoundingClientRect().bottom - passage.getBoundingClientRect().bottom };
      });
      expect(padding.sides).toEqual(["16px", "16px", "16px", "16px"]);
      expect(padding.minHeight).toBe("0px");
      expect(padding.bottom).toBeCloseTo(16, 0);
      await page.mouse.move(0, 0);
      await page.screenshot({ path: join(output, `cards-${theme}.png`) });
      await page.evaluate(() => window.scrollTo(0, 650));
      await expect.poll(() => page.locator(".masthead").evaluate(element => Math.round(element.getBoundingClientRect().top))).toBe(0);
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await expect(page.getByRole("menu", { name: "Filter references" })).toBeInViewport();
      await page.screenshot({ path: join(output, `sticky-header-${theme}.png`) });
      await page.keyboard.press("Escape");
      const multi = page.getByTestId("reference-card").filter({ has: page.locator(".count-badge") }).first();
      await multi.click();
      await expect(page.locator(".thread-panel")).toBeVisible();
      await page.waitForTimeout(450);
      const header = await page.locator(".masthead").boundingBox();
      expect(header!.x + header!.width).toBeLessThan(1040);
      await page.getByRole("button", { name: "Close panel" }).click();
    }
  } finally { await opened.context.close(); await removeProfile(profile); }
});

test("skeleton shows real pending work, stops on failure, and honors reduced motion", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  const output = resolve(process.env.FEEDBACK_SCREENSHOTS || "test-results/feedback-fixes");
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await page.evaluate(() => chrome.storage.local.set({
      "group:waiting": { id: "waiting", name: "References", kind: "single", color: "grey", savedAt: 1, cardIds: ["waiting"] },
      "card:waiting": { id: "waiting", groupId: "waiting", url: "https://waiting.example/", title: "Waiting for its preview",
        site: "waiting.example", savedAt: 1, order: 0, note: "" },
      "screenshot:job:waiting": { cardId: "waiting", url: "https://waiting.example/", kind: "backfill", attempts: 0,
        createdAt: Date.now(), nextAttemptAt: Date.now() + 600_000 },
    }));
    const skeleton = page.getByRole("status", { name: "Loading preview", exact: true });
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute("aria-busy", "true");
    expect(await skeleton.evaluate(element => getComputedStyle(element, "::after").animationName)).toBe("thumbnail-loading");
    await mkdir(output, { recursive: true });
    await page.screenshot({ path: join(output, "skeleton-light.png") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await skeleton.evaluate(element => getComputedStyle(element, "::after").animationName)).toBe("none");
    await page.evaluate(async () => {
      await chrome.storage.local.set({ "screenshot:status:waiting": { state: "failed", updatedAt: Date.now(), error: "Capture unavailable" } });
      await chrome.storage.local.remove("screenshot:job:waiting");
    });
    await expect(skeleton).toHaveCount(0);
    await expect(page.getByRole("status")).toHaveText("Preview unavailable");
    await expect(page.getByTestId("reference-card")).toHaveAttribute("data-count", "1");
  } finally { await opened.context.close(); await removeProfile(profile); }
});
