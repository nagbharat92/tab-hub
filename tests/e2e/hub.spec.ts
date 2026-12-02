import { test, expect, type BrowserContext } from "@playwright/test";
import { createGroup, launch, newProfile, removeProfile } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

test("hub displays native groups, local visuals and intentional fallbacks; search narrows real cards", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const urls = ["/long-title", "/no-preview", "/broken-preview", "/broken-favicon", "/huge", "/blocked-frame"].map(path => `${fixture.base}${path}`);
    const { groupId } = await createGroup(opened.worker, urls, "Collected for layout");
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`chrome-extension://${opened.id}/hub.html`);
    const saved = await page.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId);
    expect(saved).toMatchObject({ ok: true, result: { saved: 6 } });
    await expect(page.getByTestId("reference-card")).toHaveCount(6);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "Collected for layout" })).toBeVisible();
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    // Every saved page is a standard card; real local screenshots fill them progressively.
    await expect.poll(() => page.locator(".face-standard").count()).toBe(6);
    await expect.poll(() => page.locator(".standard-image").count(), { timeout: 20_000 }).toBe(6);
    const image = page.getByTestId("reference-card").filter({ hasText: "An enormously tall page" }).locator(".standard-image");
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const imageSources = await page.locator(".standard-image").evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).src));
    expect(imageSources.length).toBeGreaterThan(0);
    expect(imageSources.every(source => source.startsWith("blob:"))).toBe(true);

    await page.getByRole("searchbox", { name: "Search references" }).fill("no preview");
    await expect(page.getByTestId("reference-card")).toHaveCount(1);
    await page.getByRole("searchbox", { name: "Search references" }).fill("");
    await expect(page.getByTestId("reference-card")).toHaveCount(6);
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});

test("async local screenshots fill every saved card without changing its count or order", async () => {
  const fixture = await startFixtureServer();
  const profile = await newProfile();
  let context: BrowserContext | undefined;
  try {
    const opened = await launch(profile);
    context = opened.context;
    const { groupId } = await createGroup(opened.worker, Array.from({ length: 10 }, (_, index) => `${fixture.base}/slow/${index}`));
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${opened.id}/hub.html`);
    for (const other of context.pages()) {
      if (other !== hub && other.url().startsWith(`chrome-extension://${opened.id}/hub.html`)) await other.close();
    }
    expect(await hub.evaluate(id => chrome.runtime.sendMessage({ type: "capture-group", groupId: id }), groupId)).toMatchObject({ ok: true, result: { saved: 10 } });
    await expect(hub.getByTestId("reference-card")).toHaveCount(10);
    const order = () => hub.getByTestId("reference-card").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.threadId));
    const before = await order();
    for (const card of await hub.getByTestId("reference-card").all()) await card.scrollIntoViewIfNeeded();
    // Screenshots arrive progressively from the background capture, but never add a save or reorder.
    await expect.poll(() => hub.locator(".standard-image").count(), { timeout: 30_000 }).toBe(10);
    await expect(hub.getByTestId("reference-card")).toHaveCount(10);
    expect(await order()).toEqual(before);
    expect(await hub.locator(".count-badge").count()).toBe(0);
  } finally {
    await context?.close();
    await removeProfile(profile);
    await fixture.close();
  }
});
