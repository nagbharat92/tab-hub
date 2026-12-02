import { chromium, expect, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { normalizePageUrl } from "../../src/urls";
import { existsSync } from "node:fs";

const extensionPath = resolve(process.env.BASELINE_EXTENSION || ".output/feedback-fixes-chrome-mv3");

// Keep profiles out of both Git and Playwright's per-run output cleanup.
export const newProfile = () => mkdtemp(join(resolve("node_modules"), ".tab-hub-profile-"));
export const removeProfile = (profile: string) => rm(profile, { recursive: true, force: true });

export async function exportBackupFromHub(page: Page): Promise<void> {
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Export" }).click();
}

export async function importBackupInHub(page: Page, path: string): Promise<void> {
  await page.getByRole("button", { name: "More" }).click();
  const importAction = page.getByRole("menuitem", { name: "Import" });
  await expect(importAction).toBeEnabled();
  const choosing = page.waitForEvent("filechooser");
  await importAction.click();
  await (await choosing).setFiles(path);
}

export async function deletePageInHub(page: Page, title: string): Promise<void> {
  await page.getByRole("button", { name: title }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: "Undo" }).first()).toBeVisible();
}

export async function expectPagePurged(page: Page, id: string): Promise<void> {
  await expect.poll(() => page.evaluate(async cardId => {
    const records = await chrome.storage.local.get(null);
    return Boolean(records[`card:${cardId}`] ||
      records["deletion:pending"]?.cardIds?.includes(cardId) ||
      Object.entries(records).some(([key, job]) =>
        key.startsWith("soft:delete:") && job?.cardIds?.includes(cardId)));
  }, id), { timeout: 20_000 }).toBe(false);
}

// Seed a pending job written by the previous UI. Round 3 must finish and undo legacy save deletions,
// even though its only user-facing delete action now removes the whole page.
export async function legacySaveDeletion(page: Page, cardId: string): Promise<void> {
  const card = await page.evaluate(async id => (await chrome.storage.local.get(`card:${id}`))[`card:${id}`], cardId);
  if (!card) throw new Error("The legacy deletion fixture has no durable card.");
  const now = Date.now();
  const id = `legacy-${cardId}-${now}`;
  await page.evaluate(async job => chrome.storage.local.set({ [`soft:delete:${job.id}`]: job }), {
    id, threadId: normalizePageUrl(card.url), kind: "page", cardIds: [cardId], saveIds: [cardId],
    createdAt: now, expiresAt: now + 5_000
  });
}

export async function launch(profile: string, extensionOverride?: string): Promise<{ context: BrowserContext; id: string; worker: Worker }> {
  const target = extensionOverride ?? extensionPath;
  const firstLaunch = !existsSync(join(profile, "Default", "Preferences"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${target}`,
      `--load-extension=${target}`,
      "--no-first-run"
    ]
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  if (firstLaunch) {
    await expect.poll(() => worker.evaluate(id =>
      chrome.tabs.query({}).then(tabs => tabs.some(tab => tab.url?.startsWith(`chrome-extension://${id}/hub.html`))), id)).toBe(true);
  }
  return { context, id, worker };
}

export async function createGroup(worker: Worker, urls: string[], title = "Reference stack"): Promise<{ groupId: number; tabIds: number[] }> {
  return worker.evaluate(async ({ urls, title }) => {
    const tabIds: number[] = [];
    for (const url of urls) {
      const tab = await chrome.tabs.create({ url, active: false });
      if (tab.id === undefined) throw new Error("The fixture tab has no ID.");
      tabIds.push(tab.id);
    }
    const groupId = await chrome.tabs.group({ tabIds });
    await chrome.tabGroups.update(groupId, { title, color: "blue" });
    return { groupId, tabIds };
  }, { urls, title });
}
