import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { launch, newProfile, removeProfile, importBackupInHub } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

test("narrow one-column layouts remain reachable and closing returns focus to the unchanged card", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await importBackupInHub(page, resolve("fixtures/demo-library.tabhub"));
    for (const width of [720, 390, 240]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator(".masonry-column")).toHaveCount(1);
      await page.mouse.move(0, 0);
      // A multi-save card opens the side panel; a single-save card opens its page directly (covered below).
      const card = page.getByTestId("reference-card").filter({ has: page.locator(".count-badge") }).first();
      await card.scrollIntoViewIfNeeded();
      const before = await card.evaluate(element => ({ width: (element as HTMLElement).offsetWidth, id: element.dataset.threadId }));
      expect(before.width).toBe(Math.min(260, width - 32));
      await card.click();
      await expect(page.locator(".thread-panel")).toBeInViewport({ ratio: .5 });
      await expect(page.locator(".thread-panel")).toBeVisible();
      expect(await card.evaluate(element => (element as HTMLElement).offsetWidth)).toBe(before.width);
      await page.getByRole("button", { name: "Close panel" }).click();
      await expect(page.locator(".thread-panel")).toBeHidden();
      await expect(card).toBeFocused();
      await expect(card).toBeInViewport();
      await page.keyboard.press("/");
      await expect(page.getByRole("searchbox")).toBeFocused();
      const controls = await page.locator(".header-tools").boundingBox();
      expect(controls!.x + controls!.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  } finally { await opened.context.close(); await removeProfile(profile); }
});

test("a single-save card opens its page in a new tab instead of the side panel", async () => {
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    await importBackupInHub(page, resolve("fixtures/demo-library.tabhub"));
    const single = page.getByTestId("reference-card")
      .filter({ hasNot: page.locator(".count-badge") }).first();
    await single.scrollIntoViewIfNeeded();
    const opening = opened.context.waitForEvent("page");
    await single.click();
    const tab = await opening;
    await expect(page.locator(".thread-panel")).toBeHidden();
    expect(tab.url()).not.toContain("hub.html");
    await tab.close();
  } finally { await opened.context.close(); await removeProfile(profile); }
});

test("page and fragment captures retain optional site names while raw titles remain searchable", async () => {
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const opened = await launch(profile);
  try {
    const source = await opened.context.newPage();
    await source.goto(`${fixture.base}/no-preview?site-name=page`);
    const firstId = await opened.worker.evaluate(async address => (await chrome.tabs.query({ url: address }))[0]!.id!, source.url());
    const hub = await opened.context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    expect(await hub.evaluate(tabId => chrome.runtime.sendMessage({ type: "capture-tab", tabId }), firstId)).toMatchObject({ ok: true });
    await expect(hub.getByTestId("reference-card")).toHaveCount(1);
    const first = await hub.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).find(([key]) => key.startsWith("card:"))![1]);
    expect(first.siteName).toBe("Visual Fixture");
    await hub.getByRole("searchbox").fill("Visual Fixture");
    await expect(hub.getByTestId("reference-card")).toHaveCount(1);
    const second = await opened.context.newPage();
    await second.goto(`${fixture.base}/no-preview?site-name=passage`);
    const secondId = await opened.worker.evaluate(async address => (await chrome.tabs.query({ url: address }))[0]!.id!, second.url());
    expect(await hub.evaluate(tabId => chrome.runtime.sendMessage({ type: "mark-text", tabId, selectedText: "A retained passage" }), secondId)).toMatchObject({ ok: true });
    await expect(hub.getByTestId("reference-card")).toHaveCount(2);
    const saved = await hub.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith("card:")).map(([, card]) => card));
    expect(saved.every(card => card.siteName === "Visual Fixture")).toBe(true);
    expect(saved.every(card => card.title === "A page with no preview")).toBe(true);
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});
