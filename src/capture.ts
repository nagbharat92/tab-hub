import { makeRecords, cardKey, groupKey, persistRecordsAndConfirm, withDeletionLock } from "./library";
import { captureJobRecords, kickQueue } from "./screenshots";
import type { CaptureResult, SavedCard } from "./types";

interface PagePreview {
  siteName?: string;
  previewUrl?: string;
  description?: string;
}

function readPagePreview(): PagePreview {
  const meta = (selectors: string[]) => {
    for (const selector of selectors) {
      const content = document.querySelector<HTMLMetaElement>(selector)?.content.trim();
      if (content) return content;
    }
    return undefined;
  };
  const raw = meta(['meta[property="og:image"]', 'meta[name="twitter:image"]']);
  let previewUrl: string | undefined;
  if (raw) {
    try {
      const url = new URL(raw, document.baseURI);
      if (url.protocol === "https:" || url.protocol === "http:") previewUrl = url.href;
    } catch (error) {
      console.info("Tab Hub: page preview URL was invalid; keeping its metadata.", error);
    }
  }
  return {
    siteName: meta(['meta[property="og:site_name"]', 'meta[name="application-name"]'])?.slice(0, 200),
    previewUrl,
    description: meta(['meta[property="og:description"]', 'meta[name="description"]'])?.slice(0, 500)
  };
}

export async function addPageMetadata(tab: chrome.tabs.Tab, card: SavedCard): Promise<void> {
  if (!tab.id || tab.pendingUrl || !/^https?:/.test(card.url)) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const injectedOrTimeout = await Promise.race([
      chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readPagePreview }),
      new Promise<undefined>(resolve => { timeout = setTimeout(() => resolve(undefined), 2_000); })
    ]);
    if (!injectedOrTimeout) {
      console.info("Tab Hub: page preview timed out for", card.site);
      return;
    }
    const [injected] = injectedOrTimeout;
    if (injected?.result) Object.assign(card, injected.result);
  } catch (error) {
    console.info("Tab Hub: page preview unavailable for", card.site, error);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

const pending = new Map<string, Promise<CaptureResult>>();

export function captureTabs(tabs: chrome.tabs.Tab[], group: { name: string; color: chrome.tabGroups.ColorEnum | "grey"; kind: "group" | "single" }): Promise<CaptureResult> {
  const identity = tabs.map(tab => tab.id).join(",");
  if (pending.has(identity)) return pending.get(identity)!;
  // Metadata and the durable screenshot jobs are written under the deletion lock; the long debugger
  // captures and the tab closes happen afterwards in the queue, never under that lock.
  const operation = withDeletionLock(() => saveAndEnqueue(tabs, group))
    .finally(() => pending.delete(identity));
  pending.set(identity, operation);
  return operation.then(result => { kickQueue(); return result; });
}

async function saveAndEnqueue(tabs: chrome.tabs.Tab[], options: { name: string; color: chrome.tabGroups.ColorEnum | "grey"; kind: "group" | "single" }): Promise<CaptureResult> {
  const ordered = [...tabs].sort((a, b) => a.index - b.index);
  const { group, cards } = makeRecords(ordered, options);

  await Promise.all(ordered.map((tab, index) => {
    const card = cards[index];
    if (!card) throw new Error("Capture records did not match the browser tabs.");
    return addPageMetadata(tab, card);
  }));

  const warnings: string[] = [];
  let skipped = 0;
  const entries: { card: SavedCard; tab: chrome.tabs.Tab }[] = [];
  for (const [index, tab] of ordered.entries()) {
    const card = cards[index];
    if (!card) throw new Error("Capture records did not match the browser tabs.");
    if (tab.id === undefined) {
      skipped++;
      warnings.push(`Tab ${index + 1} had no browser ID and was left open.`);
      continue;
    }
    entries.push({ card, tab });
  }
  // Persist metadata and the durable screenshot jobs together in ONE verified write under the deletion
  // lock, so a capture job can never be stranded apart from its card. The queue photographs each
  // original tab (carrying its url + window + group identity) and only then closes it — never under the
  // deletion lock and never before the save is confirmed.
  const jobRecords = await captureJobRecords(entries);
  const records: Record<string, unknown> = { [groupKey(group.id)]: group };
  for (const card of cards) records[cardKey(card.id)] = card;
  Object.assign(records, jobRecords);
  await persistRecordsAndConfirm(records);
  const queued = Object.keys(jobRecords).length;

  const first = ordered[0];
  if (!first) throw new Error("No tabs were available to save.");
  try {
    const hubUrl = chrome.runtime.getURL("hub.html");
    const windowTabs = await chrome.tabs.query({ windowId: first.windowId });
    const existingHub = windowTabs.find(tab => tab.id !== undefined && tab.url?.startsWith(hubUrl));
    if (existingHub?.id !== undefined) await chrome.tabs.update(existingHub.id, { active: true });
    else await chrome.tabs.create({ url: hubUrl, active: true, windowId: first.windowId });
  } catch (error) {
    throw new Error(`Saved ${cards.length} links, but could not open the hub. Tabs were left open: ${String(error)}`);
  }
  // Return promptly: links are saved and the hub is open. Screenshots fill in and tabs close via the queue.
  return { saved: cards.length, closed: 0, skipped, queued, groupId: group.id, warnings };
}

export async function captureGroup(groupId: number): Promise<CaptureResult> {
  const [source, tabs] = await Promise.all([chrome.tabGroups.get(groupId), chrome.tabs.query({ groupId })]);
  if (!tabs.length) throw new Error("This browser tab group is empty or no longer exists.");
  if (tabs.some(tab => (tab.pendingUrl || tab.url)?.startsWith(chrome.runtime.getURL("")))) {
    throw new Error("This group contains Tab Hub itself. Move that tab out of the group before saving; nothing was closed.");
  }
  return captureTabs(tabs, { name: source.title?.trim() || "Untitled group", color: source.color, kind: "group" });
}

export async function captureTab(tabId: number): Promise<CaptureResult> {
  const tab = await chrome.tabs.get(tabId);
  if ((tab.pendingUrl || tab.url)?.startsWith(chrome.runtime.getURL(""))) throw new Error("The Tab Hub page cannot be saved as a reference.");
  return captureTabs([tab], { name: "Individual tabs", color: "grey", kind: "single" });
}
