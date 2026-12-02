import { captureGroup, captureTab } from "@/src/capture";
import { markRegion, markText } from "@/src/fragments";
import { showRegionOverlay } from "@/src/region-overlay";
import { loadThreads } from "@/src/threads";
import { resumePendingDeletion } from "@/src/delete";
import { purgeExpiredSoftDeletes } from "@/src/soft-delete";
import { enqueueBackfill, enqueueBackfillForCards, kickQueue, resumeScreenshotQueue, SCREENSHOT_ALARM } from "@/src/screenshots";
import type { WorkerRequest, WorkerResponse } from "@/src/types";

const pendingRegions = new Map<number, Promise<Awaited<ReturnType<typeof markRegion>>>>();

function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (value === null || typeof value !== "object" || !("type" in value)) return false;
  switch (value.type) {
    case "capture-tab":
    case "mark-text":
    case "start-region":
      return "tabId" in value && typeof value.tabId === "number";
    case "capture-group":
      return "groupId" in value && typeof value.groupId === "number";
    case "mark-region":
      return "pageUrl" in value && typeof value.pageUrl === "string" &&
        "rect" in value && value.rect !== null && typeof value.rect === "object";
    case "backfill-cards":
      return !("cardIds" in value) || value.cardIds === undefined ||
        (Array.isArray(value.cardIds) && value.cardIds.every(id => typeof id === "string"));
    case "open-hub":
    case "load-threads":
      return true;
    default:
      return false;
  }
}

async function startRegion(tabId: number): Promise<null> {
  if (pendingRegions.has(tabId)) throw new Error("This region is still saving. Wait for it to finish before marking another.");
  const [injected] = await chrome.scripting.executeScript({ target: { tabId }, func: showRegionOverlay });
  if (!injected) throw new Error("The region selector could not be opened on this page.");
  return null;
}

function saveRegion(tabId: number, pageUrl: string, rect: Parameters<typeof markRegion>[2]): Promise<Awaited<ReturnType<typeof markRegion>>> {
  if (pendingRegions.has(tabId)) return Promise.reject(new Error("This region is still saving. Wait for it to finish before marking another."));
  const operation = markRegion(tabId, pageUrl, rect);
  pendingRegions.set(tabId, operation);
  void operation.then(
    () => pendingRegions.delete(tabId),
    () => pendingRegions.delete(tabId)
  );
  return operation;
}

async function openHub(): Promise<void> {
  const url = chrome.runtime.getURL("hub.html");
  const hubs = await chrome.tabs.query({ url: `${chrome.runtime.getURL("")}*` });
  const existing = hubs.find(item => item.url?.startsWith(url));
  if (existing?.id !== undefined) await chrome.tabs.update(existing.id, { active: true });
  else await chrome.tabs.create({ url });
}

export default defineBackground(() => {
  void resumePendingDeletion().then(purgeExpiredSoftDeletes)
    .catch(error => console.error("Tab Hub: deletion cleanup will retry at next launch.", error));
  // Resume durable screenshot jobs on every service worker start (no card scan here).
  resumeScreenshotQueue();
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === SCREENSHOT_ALARM) resumeScreenshotQueue();
  });
  chrome.commands.onCommand.addListener(command => {
    void chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      if (command === "open-hub") await openHub();
      else if (tab?.id !== undefined && command === "save-current-tab") await captureTab(tab.id);
      else if (tab && command === "save-current-group" && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
        await captureGroup(tab.groupId);
      else if (tab?.id !== undefined && command === "mark-selected-text") await markText(tab.id);
      else if (tab?.id !== undefined && command === "mark-region") await startRegion(tab.id);
    }).catch(error => console.error("Tab Hub: shortcut failed; source tabs remain open.", error));
  });
  chrome.runtime.onInstalled.addListener(details => {
    void (async () => {
      await chrome.contextMenus.removeAll();
      chrome.contextMenus.create({ id: "save-tab", title: "Save this tab to Tab Hub", contexts: ["page"] });
      chrome.contextMenus.create({ id: "save-group", title: "Save this tab's group to Tab Hub", contexts: ["page"] });
      chrome.contextMenus.create({ id: "mark-text", title: "Save selected passage to Tab Hub", contexts: ["selection"] });
      chrome.contextMenus.create({ id: "mark-region", title: "Mark a visible region for Tab Hub", contexts: ["page", "image"] });
      // The one-shot upgrade backfill runs only on a real install/update, not on every worker wake.
      if (details.reason === "install" || details.reason === "update") {
        await enqueueBackfill().catch(error => console.info("Tab Hub: screenshot backfill not scheduled.", error));
      }
      if (details.reason === "install") await chrome.tabs.create({ url: chrome.runtime.getURL("hub.html") });
    })().catch(error => console.error("Tab Hub: extension menu setup failed.", error));
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id === undefined) {
      console.error("Tab Hub: no tab was provided for this menu action.");
      return;
    }
    let operation: Promise<unknown>;
    switch (info.menuItemId) {
      case "save-tab":
        operation = captureTab(tab.id);
        break;
      case "save-group":
        operation = tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE
          ? captureGroup(tab.groupId) : Promise.reject(new Error("This tab is not in a browser tab group."));
        break;
      case "mark-text":
        operation = markText(tab.id, info.selectionText);
        break;
      case "mark-region":
        operation = startRegion(tab.id);
        break;
      default:
        console.error("Tab Hub: unknown context-menu action.", info.menuItemId);
        return;
    }
    void operation.then(() => info.menuItemId === "mark-text" || info.menuItemId === "mark-region"
      ? chrome.action.setBadgeText({ tabId: tab.id, text: "" }) : undefined).catch(async error => {
      console.error("Tab Hub: action failed; your tabs remain open.", error);
      try {
        await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
        await chrome.action.setTitle({ tabId: tab.id, title: `Tab Hub: ${String(error)}` });
      } catch (badgeError) {
        console.warn("Tab Hub: could not display a toolbar warning.", badgeError);
      }
    });
  });

  chrome.runtime.onMessage.addListener((message: unknown, sender, respond: (response: WorkerResponse) => void) => {
    if (!isWorkerRequest(message)) {
      console.error("Tab Hub: invalid extension command.", message);
      respond({ ok: false, error: "Invalid Tab Hub command." });
      return false;
    }
    const operation = message.type === "capture-group"
      ? captureGroup(message.groupId)
      : message.type === "capture-tab"
        ? captureTab(message.tabId)
        : message.type === "mark-text"
          ? markText(message.tabId, message.selectedText)
          : message.type === "start-region"
            ? startRegion(message.tabId)
            : message.type === "mark-region"
              ? sender.tab?.id !== undefined
                ? saveRegion(sender.tab.id, message.pageUrl, message.rect)
                : Promise.reject(new Error("A region must be marked on a live page."))
              : message.type === "load-threads"
                ? loadThreads()
                : message.type === "backfill-cards"
                ? (message.cardIds ? enqueueBackfillForCards(message.cardIds) : enqueueBackfill())
                  .then(result => { kickQueue(); return result; })
                : message.type === "open-hub"
                ? openHub().then(() => null)
                : Promise.reject(new Error("Unknown Tab Hub command."));
    void operation.then(result => respond({ ok: true, result })).catch(error => {
      console.error("Tab Hub:", error);
      respond({ ok: false, error: error instanceof Error ? error.message : String(error) });
    });
    return true;
  });
});
