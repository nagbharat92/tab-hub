import { isCardArchived } from "./archive";
import { cardKey, loadLibrary, pendingDeletionKey, persistRecordsAndConfirm, withDeletionLock } from "./library";
import { getImage, getImageIds, putImage, withCardMediaLock } from "./media";
import { isUsableThumbnail } from "./screenshot-image";
import { SCREENSHOT_STATUS_PREFIX, type ScreenshotState } from "./screenshot-state";
import { hiddenPageKey } from "./soft-delete";
import type { SavedCard } from "./types";

// Screenshots are local enrichment only. They never create a save, never change a page's count,
// order, timestamps or chosen face, and always fall back to the existing OG/placeholder visual when a
// capture is restricted, blocked or fails. A persisted screenshot signals its revision immediately so
// an open hub reloads only that image without touching the saved record. Blocked/policy targets keep
// their placeholder and are never reported as "captured".

export const SCREENSHOT_JOB_PREFIX = "screenshot:job:";
export const SCREENSHOT_REVISION_KEY = "screenshotRevision";
export const BACKFILL_INTENT_PREFIX = "screenshot:backfill-intent:";
const BACKFILL_VERSION_KEY = "screenshot:backfill:version";
const BACKFILL_VERSION = 2;
export const SCREENSHOT_ALARM = "tab-hub-screenshot-queue";
const HELPER_BLANK = "about:blank";
const SESSION_KEY = "screenshot:browser-session";

const RESTRICTED = /^(?:chrome|edge|about|devtools|view-source|chrome-extension|moz-extension|chrome-untrusted|data|blob):/i;
// RFC 2606 / 6761 reserved names never resolve. Backfill must never crawl them (e.g. synthetic
// `.example` fixtures), so it skips them instantly instead of making a doomed network request.
const RESERVED_HOST = /(^|\.)(?:example|invalid|test|localhost)$/i;
const MAX_CONCURRENT = 2;
const CDP_TIMEOUT_MS = 8_000;
const DETACH_TIMEOUT_MS = 4_000;
const LOAD_TIMEOUT_MS = 15_000;
const SOURCE_READY_TIMEOUT_MS = 12_000;
const CAPTURE_MAX_ATTEMPTS = 2;
const CAPTURE_RETRY_MS = 800;
const BACKFILL_MAX_ATTEMPTS = 3;
const BACKFILL_RETRY_MS = 30_000;

export interface ScreenshotJob {
  cardId: string;
  url: string;
  kind: "capture" | "backfill";
  tabId?: number;       // capture: the original source tab
  windowId?: number;    // source identity (recorded for every save, grouped or not)
  groupId?: number;     // source identity (chrome.tabGroups id, or TAB_GROUP_ID_NONE)
  closeOnDone?: boolean;
  browserSessionId?: string;
  helperTabId?: number; // backfill: the owned temporary helper tab, persisted before navigation
  helperToken?: string;
  helperUrl?: string;
  helperWindowId?: number;
  helperGroupId?: number;
  helperBrowserSessionId?: string;
  helperReused?: boolean;
  attempts: number;
  createdAt: number;
  nextAttemptAt: number;
  lastError?: string;
}

type CaptureOutcome = "captured" | "retry" | "blocked" | "source-changed";

const jobKey = (cardId: string) => `${SCREENSHOT_JOB_PREFIX}${cardId}`;
const statusKey = (cardId: string) => `${SCREENSHOT_STATUS_PREFIX}${cardId}`;
const pendingState = (): ScreenshotState => ({ state: "pending", updatedAt: Date.now() });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const activatedTabs = new Set<number>();
let sessionId: Promise<string> | undefined;

function currentSessionId(): Promise<string> {
  sessionId ??= (async () => {
    const existing = (await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY];
    if (typeof existing === "string") return existing;
    const id = crypto.randomUUID();
    await chrome.storage.session.set({ [SESSION_KEY]: id });
    if ((await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY] !== id) {
      throw new Error("The screenshot browser session could not be verified.");
    }
    return id;
  })().catch(error => {
    sessionId = undefined;
    throw error;
  });
  return sessionId;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function base64ToBlob(data: string, type: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes.buffer], { type });
}

async function runBounded<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) break;
      await worker(item);
    }
  });
  const results = await Promise.allSettled(runners);
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Screenshot workers failed.");
}

async function signalRevision(): Promise<void> {
  try {
    await chrome.storage.local.set({ [SCREENSHOT_REVISION_KEY]: crypto.randomUUID() });
  } catch (error) {
    console.info("Tab Hub: screenshot stored but live refresh signal failed; reopen the hub to see it.", error);
  }
}

async function removeJob(cardId: string): Promise<void> {
  await chrome.storage.local.remove(jobKey(cardId));
}

async function writeJob(job: ScreenshotJob): Promise<void> {
  await persistRecordsAndConfirm({
    [jobKey(job.cardId)]: job, [statusKey(job.cardId)]: pendingState(),
  }, chrome.storage.local, "Screenshot job");
}

async function setJobState(job: ScreenshotJob, state: ScreenshotState["state"], error?: string): Promise<void> {
  await withCardMediaLock(job.cardId, async () => {
    const records = await chrome.storage.local.get([cardKey(job.cardId), pendingDeletionKey]);
    const card = records[cardKey(job.cardId)] as SavedCard | undefined;
    const deleting = (records[pendingDeletionKey] as { cardIds?: string[] } | undefined)?.cardIds?.includes(job.cardId);
    if (!card || card.url !== job.url || deleting) {
      await chrome.storage.local.remove(statusKey(job.cardId));
      return;
    }
    await persistRecordsAndConfirm({
      [statusKey(job.cardId)]: { state, updatedAt: Date.now(), ...(error ? { error } : {}) } satisfies ScreenshotState,
    }, chrome.storage.local, "Thumbnail status");
  });
}

// Bounded, best-effort detach that never blocks the queue. A late-resolving attach (after we gave up)
// is cleaned up by its own continuation below, so the queue lock is never held on a stalled attach.
async function safeDetach(target: chrome.debugger.Debuggee): Promise<void> {
  try { await withTimeout(chrome.debugger.detach(target), DETACH_TIMEOUT_MS, "Debugger detach timed out."); }
  catch (error) { console.info("Tab Hub: debugger detach skipped (already detached or busy).", error); }
}

// Attach, run, and always release the DevTools session for one tab. If the attach stalls past the
// timeout we return without blocking; if it later resolves, a detached continuation releases it. We
// never detach a session we did not open (e.g. when the user already has DevTools attached).
async function withDebuggerSession<T>(
  tabId: number, run: (target: chrome.debugger.Debuggee) => Promise<T>, job?: ScreenshotJob,
): Promise<T | undefined> {
  const target: chrome.debugger.Debuggee = { tabId };
  let attached = false;
  let settled = false;
  const attaching = chrome.debugger.attach(target, "1.3");
  attaching.then(
    () => { attached = true; if (settled) void safeDetach(target); },
    () => { /* never attached (DevTools open, policy, or gone): nothing to detach */ }
  );
  try {
    await withTimeout(attaching, CDP_TIMEOUT_MS, "Debugger attach timed out.");
    attached = true;
    return await run(target);
  } catch (error) {
    if (job) job.lastError = /policy|not allowed|denied|cannot access|restricted/i.test(String(error))
      ? "Browser policy does not allow a thumbnail for this page."
      : /another debugger|already attached/i.test(String(error))
        ? "This page is already attached to another debugger."
        : "The browser could not render or capture this page within the time limit.";
    console.info("Tab Hub: DevTools session unavailable for this tab; keeping fallback.", error);
    return undefined;
  } finally {
    settled = true;
    if (attached) await safeDetach(target);
  }
}

function send<T = unknown>(target: chrome.debugger.Debuggee, method: string, params?: object, timeout = CDP_TIMEOUT_MS): Promise<T> {
  return withTimeout(chrome.debugger.sendCommand(target, method, params) as Promise<T>, timeout, `${method} timed out.`);
}

async function captureScreenshotBlob(target: chrome.debugger.Debuggee): Promise<Blob | undefined> {
  const result = await withTimeout(
    send<{ data?: string }>(target, "Page.captureScreenshot", { format: "jpeg", quality: 70, captureBeyondViewport: false }),
    CDP_TIMEOUT_MS, "Screenshot command timed out."
  );
  if (!result?.data) return undefined;
  const blob = base64ToBlob(result.data, "image/jpeg");
  return await isUsableThumbnail(blob, true) ? blob : undefined;
}

// Observe the original document without navigating, activating, resizing, scrolling, changing its JS
// policy, or waiting forever for ads/network-idle. Failed page images do not block the rest of a page.
async function waitForSourceRender(target: chrome.debugger.Debuggee, job: ScreenshotJob): Promise<boolean> {
  const deadline = Date.now() + SOURCE_READY_TIMEOUT_MS;
  const command = <T = unknown>(method: string, params?: object) =>
    send<T>(target, method, params, Math.max(1, Math.min(CDP_TIMEOUT_MS, deadline - Date.now())));
  await command("Page.enable");
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(job.tabId!);
    if ((!sameSource(tab, job) && !loadingSource(tab, job)) || tab.discarded) return false;
    if (tab.pendingUrl) { await sleep(150); continue; }
    const frame = await command<{ frameTree: { frame: { url: string } } }>("Page.getFrameTree");
    if (frame.frameTree.frame.url !== job.url) return false;
    const ready = await command<{ result?: { value?: boolean }; exceptionDetails?: object }>("Runtime.evaluate", {
      expression: `(async () => {
        if (document.readyState === "loading" || !document.body ||
          document.documentElement.clientWidth <= 1 || document.documentElement.clientHeight <= 1) return false;
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const visible = image => {
          const box = image.getBoundingClientRect();
          return box.width > 1 && box.height > 1 && box.bottom > 0 && box.right > 0 &&
            box.top < innerHeight && box.left < innerWidth;
        };
        await Promise.race([Promise.all([
          document.fonts ? document.fonts.ready : Promise.resolve(),
          ...Array.from(document.images).filter(visible).map(async image => {
            if (!image.complete) await Promise.race([
              new Promise(resolve => {
                const done = () => { image.removeEventListener("load", done); image.removeEventListener("error", done); resolve(); };
                image.addEventListener("load", done); image.addEventListener("error", done);
                setTimeout(done, 1000);
              }), pause(1000)
            ]);
            if (image.complete && image.naturalWidth > 0) await image.decode().catch(() => {});
          })
        ]), pause(1200)]);
        await pause(180);
        return document.readyState !== "loading" && !!document.body &&
          (!document.fonts || document.fonts.status !== "loading") &&
          Array.from(document.images).filter(visible).every(image => image.complete);
      })()`,
      awaitPromise: true, returnByValue: true,
    });
    if (ready.exceptionDetails) return false;
    if (ready.result?.value === true) return true;
    await sleep(150);
  }
  return false;
}

// Photograph an already-open original tab. Verifies the tab still shows the expected URL before and
// after the capture; never navigates or closes anything.
async function debuggerScreenshot(tabId: number, job: ScreenshotJob): Promise<Blob | undefined> {
  return withDebuggerSession(tabId, async target => {
    const current = await chrome.tabs.get(tabId);
    if ((!sameSource(current, job) && !loadingSource(current, job)) || current.discarded ||
      !await waitForSourceRender(target, job)) return undefined;
    const blob = await captureScreenshotBlob(target);
    const after = await chrome.tabs.get(tabId);
    if (!blob || !sameSource(after, job) || after.discarded) return undefined;
    return blob;
  }, job);
}

async function storeScreenshot(cardId: string, expectedUrl: string, blob: Blob): Promise<boolean> {
  const stored = await withCardMediaLock(cardId, async () => {
    const records = await chrome.storage.local.get([cardKey(cardId), pendingDeletionKey]);
    const card = records[cardKey(cardId)] as SavedCard | undefined;
    const deleting = (records[pendingDeletionKey] as { cardIds?: string[] } | undefined)?.cardIds?.includes(cardId);
    // Never resurrect a deleted card and never overwrite a card replaced for a different URL.
    if (!card || card.url !== expectedUrl || deleting) return false;
    await putImage(cardId, blob);
    // Metadata can disappear while IndexedDB commits. Its deletion owns the same media lock and will
    // clean those bytes; never publish a success state for a reference that is already gone.
    const after = await chrome.storage.local.get([cardKey(cardId), pendingDeletionKey]);
    if (after[cardKey(cardId)]?.url !== expectedUrl ||
      after[pendingDeletionKey]?.cardIds?.includes(cardId)) return false;
    await persistRecordsAndConfirm({
      [statusKey(cardId)]: { state: "captured", updatedAt: Date.now() } satisfies ScreenshotState,
    }, chrome.storage.local, "Captured thumbnail status");
    return true;
  });
  if (stored) await signalRevision();
  return stored;
}

function sameSource(tab: chrome.tabs.Tab, job: ScreenshotJob): boolean {
  return tab.url === job.url && !tab.pendingUrl &&
    (job.windowId === undefined || tab.windowId === job.windowId) &&
    (job.groupId === undefined || tab.groupId === job.groupId);
}

function loadingSource(tab: chrome.tabs.Tab, job: ScreenshotJob): boolean {
  return tab.pendingUrl === job.url && (tab.url === job.url || tab.url === HELPER_BLANK || !tab.url) &&
    (job.windowId === undefined || tab.windowId === job.windowId) &&
    (job.groupId === undefined || tab.groupId === job.groupId);
}

async function attemptCapture(tabId: number, job: ScreenshotJob, card: SavedCard): Promise<CaptureOutcome> {
  if (!/^https?:/i.test(card.url) || RESTRICTED.test(card.url)) return "blocked";
  let tab: chrome.tabs.Tab;
  try { tab = await chrome.tabs.get(tabId); }
  catch { return "source-changed"; } // tab closed: leave nothing to do
  // The user navigated, regrouped, or moved the tab to another window: this is no longer the save.
  if (!sameSource(tab, job) && !loadingSource(tab, job)) return "source-changed";
  if (tab.discarded) {
    job.lastError = "This tab is sleeping. Its original page was not reloaded for a thumbnail.";
    return "blocked";
  }
  const blob = await debuggerScreenshot(tabId, job);
  if (!blob) {
    const after = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!after || (!sameSource(after, job) && !loadingSource(after, job))) return "source-changed";
    return job.lastError?.startsWith("Browser policy") ? "blocked" : "retry";
  }
  return await storeScreenshot(card.id, card.url, blob) ? "captured" : "blocked";
}

// Close the original source tab only inside the deletion lock, re-validating the saved metadata and
// full source identity at the last instant. A deletion can never win between this check and the close,
// and the long capture already ran outside this lock.
async function closeSourceTab(job: ScreenshotJob): Promise<void> {
  if (!job.closeOnDone || job.tabId === undefined) return;
  if (job.browserSessionId !== await currentSessionId()) return;
  await withDeletionLock(async () => {
    const records = await chrome.storage.local.get([cardKey(job.cardId), pendingDeletionKey]);
    const card = records[cardKey(job.cardId)] as SavedCard | undefined;
    const deleting = (records[pendingDeletionKey] as { cardIds?: string[] } | undefined)?.cardIds?.includes(job.cardId);
    if (!card || card.url !== job.url || deleting) return; // save deleted or changed: leave the tab safe
    try {
      const tab = await chrome.tabs.get(job.tabId!);
      if (sameSource(tab, job) && !tab.active) await chrome.tabs.remove(job.tabId!);
      else console.info("Tab Hub: source tab changed or was revisited; leaving it open.");
    } catch { /* tab already gone */ }
  });
}

function isBackfillable(url: string): boolean {
  if (!/^https?:/i.test(url) || RESTRICTED.test(url)) return false;
  try { return !RESERVED_HOST.test(new URL(url).hostname); }
  catch { return false; }
}

function helperBlank(job: ScreenshotJob): string {
  return job.helperToken ? `${HELPER_BLANK}#tab-hub-${job.helperToken}` : HELPER_BLANK;
}

function isOwnedHelper(tab: chrome.tabs.Tab, job: ScreenshotJob): boolean {
  if (job.helperReused || activatedTabs.has(tab.id ?? -1) || tab.active ||
    (job.helperWindowId !== undefined && tab.windowId !== job.helperWindowId) ||
    (job.helperGroupId !== undefined && tab.groupId !== job.helperGroupId)) return false;
  const allowed = new Set([HELPER_BLANK, helperBlank(job), job.url, job.helperUrl ?? ""]);
  return allowed.has(tab.url ?? "") && (!tab.pendingUrl || allowed.has(tab.pendingUrl));
}

async function updateHelper(job: ScreenshotJob, update: Partial<ScreenshotJob>): Promise<ScreenshotJob> {
  return withDeletionLock(async () => {
    const records = await chrome.storage.local.get(jobKey(job.cardId));
    const current = records[jobKey(job.cardId)] as ScreenshotJob | undefined;
    if (!current || current.kind !== "backfill" || current.helperToken !== job.helperToken) {
      throw new Error("The temporary screenshot job changed.");
    }
    const next = { ...current, ...update, helperReused: current.helperReused || update.helperReused };
    await writeJob(next);
    Object.assign(job, next);
    return next;
  });
}

async function closeHelper(job: ScreenshotJob): Promise<void> {
  if (job.helperTabId === undefined) return;
  const records = await chrome.storage.local.get(jobKey(job.cardId));
  const latest = records[jobKey(job.cardId)] as ScreenshotJob | undefined;
  const ownership = latest?.helperToken === job.helperToken ? { ...job, ...latest } : job;
  let tab: chrome.tabs.Tab;
  try {
    tab = await withTimeout(chrome.tabs.get(job.helperTabId), DETACH_TIMEOUT_MS, "Helper lookup timed out.");
  } catch (error) {
    if (String(error).includes("No tab with id")) return;
    throw error;
  }
  if (ownership.helperBrowserSessionId !== await currentSessionId() &&
    !(ownership.helperToken && tab.url === helperBlank(ownership) && !tab.pendingUrl)) {
    job.helperReused = true;
    console.info("Tab Hub: a previous-browser helper ID is no longer trusted; retaining that tab.");
    return;
  }
  if (isOwnedHelper(tab, ownership)) {
    await withTimeout(chrome.tabs.remove(job.helperTabId), DETACH_TIMEOUT_MS, "Helper cleanup timed out.");
  } else {
    job.helperReused = true;
    console.info("Tab Hub: screenshot helper was reused; retaining the user's tab.");
  }
}

// Navigate the helper and capture it, guarding the ACTUAL response (headers + redirects) so an
// authenticated GET or redirect that returns an attachment or non-HTML is aborted before any download.
// Downloads are denied for this helper target only (never a global policy), covering script/blob
// download vectors too; the original tab's scripts/downloads are never touched.
async function helperCapture(target: chrome.debugger.Debuggee, job: ScreenshotJob): Promise<{ blob?: Blob; rejected: boolean }> {
  const tabId = job.helperTabId!;
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  const command = <T = unknown>(method: string, params?: object) =>
    send<T>(target, method, params, Math.max(1, Math.min(CDP_TIMEOUT_MS, deadline - Date.now())));
  await command("Page.enable");
  const frame = await command<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
  const rootFrameId = frame.frameTree.frame.id;
  // A tab-target debugger cannot set a (browser-level) download policy. Instead we disable JavaScript
  // for THIS temporary helper only (never the user's original tabs), which closes script- and
  // blob-triggered download vectors. Quality limitation: JS-rendered content is not executed in the
  // backfill helper, so the screenshot reflects the server-rendered HTML only.
  await command("Emulation.setScriptExecutionDisabled", { value: true });
  await command("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Response" }] });
  let rejected = false;
  const onEvent = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
    if (source.tabId !== tabId || method !== "Fetch.requestPaused") return;
    const paused = params as {
      requestId: string; resourceType?: string; responseStatusCode?: number;
      request?: { url?: string };
      frameId?: string;
      responseHeaders?: { name: string; value: string }[];
    };
    void (async () => {
      try {
        const records = await chrome.storage.local.get(jobKey(job.cardId));
        const latest = records[jobKey(job.cardId)] as ScreenshotJob | undefined;
        const current = await chrome.tabs.get(tabId);
        if (latest?.helperReused || activatedTabs.has(tabId) || current.active ||
          current.windowId !== job.helperWindowId || current.groupId !== job.helperGroupId) {
          await updateHelper(job, { helperReused: true });
          await send(target, "Emulation.setScriptExecutionDisabled", { value: false }, DETACH_TIMEOUT_MS);
          await send(target, "Fetch.disable", undefined, DETACH_TIMEOUT_MS);
          return;
        }
        const status = paused.responseStatusCode ?? 0;
        if (paused.resourceType === "Document") {
          if (paused.frameId !== rootFrameId) {
            await command("Fetch.failRequest", { requestId: paused.requestId, errorReason: "Aborted" });
            return;
          }
          const header = (name: string) => paused.responseHeaders?.find(entry => entry.name.toLowerCase() === name)?.value ?? "";
          const disposition = header("content-disposition").toLowerCase();
          const type = header("content-type").split(";")[0]?.trim().toLowerCase() ?? "";
          // Guard the ACTUAL response: deny attachments and non-HTML documents before any download.
          const redirect = status >= 300 && status < 400 && status !== 304;
          const html = status >= 200 && status < 300 && (type === "text/html" || type === "application/xhtml+xml");
          if (disposition.includes("attachment") || (!redirect && !html)) {
            rejected = true;
            job.lastError = "This response is a download or unsupported document, not a capturable page.";
            await command("Fetch.failRequest", { requestId: paused.requestId, errorReason: "Aborted" });
            return;
          }
          const address = paused.request?.url ?? job.url;
          const location = header("location");
          const ownedUrl = redirect && location ? new URL(location, address).href : address;
          if (!/^https?:/i.test(ownedUrl)) throw new Error("The screenshot helper redirected to a restricted URL.");
          await updateHelper(job, { helperUrl: ownedUrl });
          if (html) {
            await command("Fetch.continueResponse", {
              requestId: paused.requestId, responseCode: status,
              responseHeaders: [...(paused.responseHeaders ?? []), {
                name: "Content-Security-Policy",
                value: "sandbox allow-same-origin; script-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'",
              }],
            });
            return;
          }
        }
        await command("Fetch.continueResponse", { requestId: paused.requestId });
      } catch (error) {
        rejected = true;
        console.warn("Tab Hub: screenshot response was not safely accepted.", error);
        try { await send(target, "Fetch.failRequest", { requestId: paused.requestId, errorReason: "Aborted" }, DETACH_TIMEOUT_MS); }
        catch (abortError) { console.info("Tab Hub: paused screenshot response was already stopped.", abortError); }
      }
    })();
  };
  chrome.debugger.onEvent.addListener(onEvent);
  try {
    await updateHelper(job, { helperUrl: job.url });
    const nav = await command<{ errorText?: string }>("Page.navigate", { url: job.url });
    if (nav?.errorText) {
      job.lastError = "The page could not be safely loaded for a thumbnail.";
      return { rejected: true };
    }
    while (Date.now() < deadline && !rejected) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab) return { rejected: true };
      if (activatedTabs.has(tabId) || tab.active || tab.windowId !== job.helperWindowId || tab.groupId !== job.helperGroupId) {
        await updateHelper(job, { helperReused: true });
        return { rejected: true };
      }
      if (tab.status === "complete" && !tab.pendingUrl && tab.url === job.url) break;
      await sleep(150);
    }
    if (rejected) return { rejected: true };
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    // A denied download leaves the helper at about:blank: the URL will not match, so we abort cleanly.
    if (!tab || tab.url !== job.url || tab.pendingUrl || job.helperReused) return { rejected: true };
    if (tab.status !== "complete") {
      job.lastError = "The page did not finish loading within the thumbnail time limit.";
      return { rejected: false };
    }
    // Reattach to the real destination so target-specific screenshot policy is checked after navigation.
    await send(target, "Page.stopLoading", undefined, DETACH_TIMEOUT_MS);
    await withTimeout(chrome.debugger.detach(target), DETACH_TIMEOUT_MS, "Screenshot policy recheck detach timed out.");
    const blob = await withDebuggerSession(tabId, async currentTarget => {
      await send(currentTarget, "Page.enable");
      await sleep(180);
      return captureScreenshotBlob(currentTarget);
    }, job);
    const after = await chrome.tabs.get(tabId);
    if (after.url !== job.url || after.pendingUrl || !isOwnedHelper(after, job)) return { rejected: true };
    return { blob, rejected: false };
  } finally {
    try {
      const records = await chrome.storage.local.get(jobKey(job.cardId));
      const latest = records[jobKey(job.cardId)] as ScreenshotJob | undefined;
      if (latest && latest.helperToken === job.helperToken && latest.helperReused) job.helperReused = true;
      const current = await withTimeout(chrome.tabs.get(tabId), DETACH_TIMEOUT_MS, "Helper ownership check timed out.")
        .catch(() => undefined);
      if (current && !isOwnedHelper(current, job)) job.helperReused = true;
      if (!job.helperReused) {
        try { await send(target, "Page.stopLoading", undefined, DETACH_TIMEOUT_MS); }
        catch (error) { console.info("Tab Hub: temporary navigation was already stopped.", error); }
      }
      await closeHelper(job);
      if (job.helperReused) {
        try {
          await send(target, "Emulation.setScriptExecutionDisabled", { value: false }, DETACH_TIMEOUT_MS);
          await send(target, "Fetch.disable", undefined, DETACH_TIMEOUT_MS);
        } catch (error) {
          if (!/not attached|No tab with id/i.test(String(error))) throw error;
          console.info("Tab Hub: temporary helper restrictions were already released.", error);
        }
      }
    } finally {
      chrome.debugger.onEvent.removeListener(onEvent);
    }
  }
}

async function runBackfill(job: ScreenshotJob, card: SavedCard): Promise<CaptureOutcome> {
  if (!isBackfillable(card.url)) return "blocked";
  // Reuse or discard a helper persisted by a prior attempt (e.g. before a worker restart).
  try {
    if (!job.helperToken) {
      job.helperToken = crypto.randomUUID();
      job.helperBrowserSessionId = await currentSessionId();
      await writeJob(job);
    }
    if (job.helperTabId === undefined) {
      const existing = (await chrome.tabs.query({})).find(tab => tab.url === helperBlank(job) && !tab.active);
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"], populate: true });
      const windowId = windows.find(window => window.tabs?.length)?.id;
      if (!existing && windowId === undefined) throw new Error("No existing browser window is available for a background thumbnail.");
      const creating = existing ? Promise.resolve(existing) : chrome.tabs.create({ url: helperBlank(job), active: false, windowId });
      let created: chrome.tabs.Tab;
      try {
        created = await withTimeout(creating, CDP_TIMEOUT_MS, "Screenshot helper creation timed out.");
      } catch (error) {
        void creating.then(async tab => {
          if (tab.id !== undefined) await closeHelper({ ...job, helperTabId: tab.id, helperWindowId: tab.windowId, helperGroupId: tab.groupId });
        }).catch(cleanupError => console.warn("Tab Hub: late helper cleanup failed.", cleanupError));
        throw error;
      }
      if (created.id === undefined) throw new Error("The temporary screenshot tab has no ID.");
      Object.assign(job, { helperTabId: created.id, helperWindowId: created.windowId, helperGroupId: created.groupId });
      await writeJob(job);
    }
    const helperTabId = job.helperTabId;
    if (helperTabId === undefined) throw new Error("The temporary screenshot tab is unavailable.");
    const result = await withDebuggerSession(helperTabId, target => helperCapture(target, job), job);
    if (result === undefined) return job.helperReused || job.lastError?.startsWith("Browser policy") ? "blocked" : "retry";
    if (result.rejected) return "blocked";         // attachment / non-HTML / denied download
    if (!result.blob) return job.lastError?.startsWith("Browser policy") ? "blocked" : "retry";
    return await storeScreenshot(card.id, card.url, result.blob) ? "captured" : "blocked";
  } finally {
    await closeHelper(job);
  }
}

async function processJob(job: ScreenshotJob): Promise<void> {
  const records = await chrome.storage.local.get([cardKey(job.cardId), pendingDeletionKey, hiddenPageKey(job.cardId)]);
  const card = records[cardKey(job.cardId)] as SavedCard | undefined;
  const deleting = (records[pendingDeletionKey] as { cardIds?: string[] } | undefined)?.cardIds?.includes(job.cardId);
  // Card deleted, changed URL, or deletion in flight: clean up any helper, drop the job, leave the
  // source tab untouched.
  if (!card || card.url !== job.url || deleting) {
    await closeHelper(job);
    await removeJob(job.cardId);
    await chrome.storage.local.remove(statusKey(job.cardId));
    return;
  }
  // Backfill never touches hidden fragment-only parents or archived references.
  const library = job.kind === "backfill" ? await loadLibrary() : undefined;
  if (job.kind === "backfill" && (records[hiddenPageKey(job.cardId)] || library && isCardArchived(card, library.archives))) {
    await closeHelper(job);
    await setJobState(job, "blocked", "Thumbnail work stopped because this reference is hidden or archived.");
    await removeJob(job.cardId);
    return;
  }
  if (job.kind === "capture" && job.browserSessionId !== await currentSessionId()) {
    await persistRecordsAndConfirm(backfillIntentRecords([job.cardId]), chrome.storage.local, "Restart thumbnail intent");
    await removeJob(job.cardId);
    wakeRequested = true;
    return;
  }
  if (await hasCapturedThumbnail(job)) {
    await closeHelper(job);
    if (job.kind === "capture") await closeSourceTab(job);
    await removeJob(job.cardId);
    return;
  }

  await setJobState(job, "pending");
  const outcome = job.kind === "capture" && job.tabId !== undefined
    ? await attemptCapture(job.tabId, job, card)
    : job.kind === "backfill"
      ? await runBackfill(job, card)
      : "blocked";

  if (outcome === "source-changed") {
    await setJobState(job, "failed", "The original tab was closed, moved or navigated before its thumbnail was ready.");
    await removeJob(job.cardId); // leave the moved/closed source tab safe
    return;
  }
  if (outcome === "captured" || outcome === "blocked") {
    if (outcome === "blocked") await setJobState(job, "blocked",
      job.lastError ?? "This page cannot be safely captured. Its existing image has been kept.");
    if (job.kind === "capture") await closeSourceTab(job);
    await removeJob(job.cardId);
    return;
  }
  await retryJob(job);
}

// Keep operational errors finite too, not just empty capture responses. The memory guard prevents a
// failed storage writer from hot-looping the unchanged due job; durable intent is retained if even a
// terminal status cannot be written. It never turns an unknown storage result into "captured".
const interruptedJobs = new Map<string, { createdAt: number; attempts: number; nextAttemptAt: number }>();

async function hasCapturedThumbnail(job: ScreenshotJob): Promise<boolean> {
  const state = (await chrome.storage.local.get(statusKey(job.cardId)))[statusKey(job.cardId)] as ScreenshotState | undefined;
  if (state?.state !== "captured") return false;
  const image = await getImage(job.cardId);
  return !!image && await isUsableThumbnail(image, true);
}

async function retryJob(job: ScreenshotJob, interrupted = false, retainHelper = false): Promise<void> {
  const max = job.kind === "capture" ? CAPTURE_MAX_ATTEMPTS : BACKFILL_MAX_ATTEMPTS;
  const captured = await hasCapturedThumbnail(job);
  if (job.attempts + 1 >= max) {
    if (!captured) {
      await setJobState(job, job.lastError?.startsWith("Browser policy") ? "blocked" : "failed",
        job.lastError ?? "No usable thumbnail was available after the limited capture attempts.");
    }
    if (retainHelper) {
      await persistRecordsAndConfirm({
        [jobKey(job.cardId)]: { ...job, attempts: max, nextAttemptAt: Date.now() + 60_000 },
      }, chrome.storage.local, "Thumbnail cleanup intent");
      // Ownership cannot be forgotten until cleanup is verified. A cleanup-only wake never revisits
      // the website, and a persistent browser/storage failure leaves explicit unknown intent.
      await closeHelper(job);
    }
    if (job.kind === "capture") await closeSourceTab(job);
    await removeJob(job.cardId);
    return;
  }
  const cleared = retainHelper ? {} : {
    helperTabId: undefined, helperToken: undefined, helperUrl: undefined,
    helperWindowId: undefined, helperGroupId: undefined, helperReused: undefined,
    helperBrowserSessionId: undefined,
  };
  const next: ScreenshotJob = {
    ...job, ...cleared,
    attempts: job.attempts + 1,
    nextAttemptAt: Date.now() + (job.kind === "capture" || interrupted ? CAPTURE_RETRY_MS : BACKFILL_RETRY_MS),
    lastError: job.lastError ?? "The page has not produced a usable thumbnail yet.",
  };
  if (captured) await persistRecordsAndConfirm({ [jobKey(job.cardId)]: next }, chrome.storage.local, "Thumbnail cleanup retry");
  else await writeJob(next);
}

async function processJobSafely(job: ScreenshotJob): Promise<void> {
  const remembered = interruptedJobs.get(job.cardId);
  const max = job.kind === "capture" ? CAPTURE_MAX_ATTEMPTS : BACKFILL_MAX_ATTEMPTS;
  try {
    if (job.attempts >= max || remembered?.createdAt === job.createdAt && remembered.attempts >= max) {
      if (!await hasCapturedThumbnail(job)) {
        await setJobState(job, "failed", "Thumbnail storage or cleanup could not be completed after the limited attempts.");
      }
      await closeHelper(job);
      await removeJob(job.cardId);
    } else await processJob(job);
    interruptedJobs.delete(job.cardId);
  } catch (error) {
    await recordInterruption(job, error);
  }
}

async function recordInterruption(job: ScreenshotJob, error: unknown): Promise<void> {
  console.warn("Tab Hub: thumbnail attempt interrupted; keeping the saved reference.", error);
  let retainHelper = false;
  try { await closeHelper(job); }
  catch (cleanupError) {
    retainHelper = true;
    console.info("Tab Hub: helper cleanup will be retried.", cleanupError);
  }
  job.lastError = "Thumbnail storage, rendering or cleanup could not be completed.";
  const remembered = interruptedJobs.get(job.cardId);
  const attempts = Math.max(job.attempts, remembered?.createdAt === job.createdAt ? remembered.attempts : 0);
  interruptedJobs.set(job.cardId, {
    createdAt: job.createdAt, attempts: attempts + 1, nextAttemptAt: Date.now() + CAPTURE_RETRY_MS,
  });
  try {
    await retryJob({ ...job, attempts }, true, retainHelper);
    interruptedJobs.delete(job.cardId);
  } catch (writeError) {
    // Do not visit the website again once this worker has exhausted the budget, even when storing
    // that fact is unavailable. A later wake only retries status/cleanup, retaining the explicit job.
    const guard = interruptedJobs.get(job.cardId)!;
    const max = job.kind === "capture" ? CAPTURE_MAX_ATTEMPTS : BACKFILL_MAX_ATTEMPTS;
    guard.nextAttemptAt = Date.now() + (guard.attempts >= max ? 60_000 : CAPTURE_RETRY_MS);
    console.warn("Tab Hub: thumbnail intent is retained because its retry state could not be verified.", writeError);
  }
}
async function readJobs(): Promise<ScreenshotJob[]> {
  const records = await chrome.storage.local.get(null);
  return Object.entries(records)
    .filter(([key]) => key.startsWith(SCREENSHOT_JOB_PREFIX))
    .map(([, value]) => {
      const job = value as ScreenshotJob;
      const guard = interruptedJobs.get(job.cardId);
      return guard?.createdAt === job.createdAt ? {
        ...job, attempts: Math.max(job.attempts, guard.attempts),
        nextAttemptAt: Math.max(job.nextAttemptAt, guard.nextAttemptAt),
      } : job;
    });
}

async function ensureAlarm(hasPending: boolean): Promise<void> {
  try {
    if (hasPending) await chrome.alarms.create(SCREENSHOT_ALARM, { periodInMinutes: 1 });
    else await chrome.alarms.clear(SCREENSHOT_ALARM);
  } catch (error) {
    console.info("Tab Hub: screenshot alarm scheduling unavailable.", error);
  }
}

// Serialize the queue across the service worker and any other context with a dedicated, non-blocking
// lock — this is NEVER the global deletion lock, and no long debugger command runs under that lock.
let wakeRequested = false;
export function kickQueue(): void {
  void navigator.locks.request(SCREENSHOT_ALARM, { ifAvailable: true }, async lock => {
    if (!lock) { wakeRequested = true; return; }
    try {
      await reconcileScreenshotStates();
      await reconcileHelpers();
      let backfillFailed = false;
      try {
        const records = await chrome.storage.local.get(null);
        const intentIds = Object.keys(records).filter(key => key.startsWith(BACKFILL_INTENT_PREFIX))
          .map(key => key.slice(BACKFILL_INTENT_PREFIX.length));
        if (intentIds.length) {
          await enqueueBackfillForCards(intentIds);
          await chrome.storage.local.remove(intentIds.map(id => `${BACKFILL_INTENT_PREFIX}${id}`));
        }
        await enqueueBackfill();
      } catch (error) {
        backfillFailed = true;
        console.warn("Tab Hub: thumbnail scheduling is pending and will retry.", error);
      }
      for (;;) {
        const now = Date.now();
        const all = await readJobs();
        const due = all.filter(job => job.nextAttemptAt <= now);
        if (!due.length) {
          if (!all.length) {
            const latest = await chrome.storage.local.get(null);
            const pendingIntents = Object.keys(latest).some(key => key.startsWith(BACKFILL_INTENT_PREFIX));
            await ensureAlarm(backfillFailed || pendingIntents || latest[BACKFILL_VERSION_KEY] !== BACKFILL_VERSION);
            return;
          }
          await ensureAlarm(true); // durable retries survive restarts via the alarm
          const soonest = Math.min(...all.map(job => job.nextAttemptAt));
          setTimeout(() => kickQueue(), Math.min(Math.max(0, soonest - Date.now()), 60_000));
          return;
        }
        await runBounded(due, MAX_CONCURRENT, processJobSafely);
      }
    } catch (error) {
      console.warn("Tab Hub: screenshot queue error; it will retry.", error);
      await ensureAlarm(true);
    } finally {
      if (wakeRequested) {
        wakeRequested = false;
        setTimeout(() => kickQueue(), 0);
      }
    }
  }).catch(error => console.warn("Tab Hub: screenshot queue could not start.", error));
}

async function reconcileScreenshotStates(): Promise<void> {
  const records = await chrome.storage.local.get(null);
  for (const key of Object.keys(records).filter(key => key.startsWith(SCREENSHOT_STATUS_PREFIX))) {
    const id = key.slice(SCREENSHOT_STATUS_PREFIX.length);
    if (records[cardKey(id)]) continue;
    await withCardMediaLock(id, async () => {
      if (!(await chrome.storage.local.get(cardKey(id)))[cardKey(id)]) await chrome.storage.local.remove(key);
    });
  }
}

// Enqueue durable capture jobs for the just-saved tabs, carrying full source identity (url + window +
// group, for grouped and single saves alike) so the queue photographs each original tab and closes it
// only if that exact identity still matches. Returns the records so the caller can persist metadata and
// jobs together in ONE verified write under the deletion lock.
export async function captureJobRecords(
  entries: { card: SavedCard; tab: chrome.tabs.Tab }[]
): Promise<Record<string, ScreenshotJob>> {
  const browserSessionId = await currentSessionId();
  const now = Date.now();
  const records: Record<string, ScreenshotJob> = {};
  for (const { card, tab } of entries) {
    if (tab.id === undefined) continue; // no browser id: cannot photograph or close
    records[jobKey(card.id)] = {
      cardId: card.id, url: card.url, kind: "capture",
      tabId: tab.id, windowId: tab.windowId, groupId: tab.groupId,
      browserSessionId,
      closeOnDone: true, attempts: 0, createdAt: now, nextAttemptAt: now
    };
  }
  return records;
}

function backfillJobFor(card: SavedCard, now: number): ScreenshotJob {
  return { cardId: card.id, url: card.url, kind: "backfill", closeOnDone: false, attempts: 0, createdAt: now, nextAttemptAt: now };
}

async function thumbnailAvailability(cardIds?: Set<string>): Promise<{ checked: Set<string>; usable: Set<string> }> {
  const ids = (await getImageIds()).filter(id => !cardIds || cardIds.has(id));
  const usable = new Set<string>();
  await runBounded(ids, MAX_CONCURRENT, async id => {
    const image = await getImage(id);
    if (image && await isUsableThumbnail(image)) usable.add(id);
  });
  return { checked: new Set(ids), usable };
}

// Enqueue backfill jobs for a specific, caller-supplied set of cards (e.g. freshly imported ones),
// independent of the upgrade version. Serialized under the deletion lock and re-checked at write time so
// it never overwrites a capture job; eligibility excludes hidden parents, archived, and reserved hosts.
export async function enqueueBackfillForCards(cardIds: string[]): Promise<number> {
  const unique = [...new Set(cardIds)];
  if (!unique.length) return 0;
  // Decoding can stall; do it outside the global deletion lock. Newly appearing
  // media is conservatively preserved when eligibility is rechecked inside the short scheduling lock.
  const availability = await thumbnailAvailability(new Set(unique));
  const created = await withDeletionLock(async () => {
    const [imageIds, records, library] = await Promise.all([getImageIds(), chrome.storage.local.get(null), loadLibrary()]);
    const stored = new Set(imageIds);
    const byId = new Map(library.cards.map(card => [card.id, card]));
    const now = Date.now();
    const jobs: Record<string, ScreenshotJob> = {};
    const statuses: Record<string, ScreenshotState> = {};
    for (const id of unique) {
      const card = byId.get(id);
      if (!card || records[hiddenPageKey(id)] || records[jobKey(id)]) continue;
      const status = records[statusKey(id)] as ScreenshotState | undefined;
      if (stored.has(id) && (availability.usable.has(id) || !availability.checked.has(id)) &&
        status?.state !== "failed" && status?.state !== "blocked") continue;
      if (isCardArchived(card, library.archives) || !isBackfillable(card.url)) {
        statuses[statusKey(id)] = {
          state: "blocked", updatedAt: now,
          error: "This reference is archived or its address is not eligible for a safe thumbnail visit.",
        };
        continue;
      }
      jobs[jobKey(id)] = backfillJobFor(card, now);
      statuses[statusKey(id)] = pendingState();
    }
    if (Object.keys(statuses).length) await persistRecordsAndConfirm({ ...jobs, ...statuses }, chrome.storage.local, "Import backfill");
    return Object.keys(jobs).length;
  });
  if (created) { await ensureAlarm(true); kickQueue(); }
  return created;
}

// One-shot upgrade backfill for every eligible existing card (no silent cap — the version is finalized
// only after all eligible cards have a durable, verified job). Serialized under the deletion lock and
// re-checked at write time so it never overwrites a capture job. On any storage failure the version is
// NOT written, so the backfill retries rather than falsely reporting success.
export async function enqueueBackfill(): Promise<number> {
  if ((await chrome.storage.local.get(BACKFILL_VERSION_KEY))[BACKFILL_VERSION_KEY] === BACKFILL_VERSION) return 0;
  const availability = await thumbnailAvailability();
  const created = await withDeletionLock(async () => {
    const version = (await chrome.storage.local.get(BACKFILL_VERSION_KEY))[BACKFILL_VERSION_KEY];
    if (version === BACKFILL_VERSION) return 0;
    const [library, imageIds, records] = await Promise.all([loadLibrary(), getImageIds(), chrome.storage.local.get(null)]);
    const stored = new Set(imageIds);
    const now = Date.now();
    const jobs: Record<string, ScreenshotJob> = {};
    const statuses: Record<string, ScreenshotState> = {};
    for (const card of library.cards) {
      if (records[hiddenPageKey(card.id)] || records[jobKey(card.id)]) continue;
      // Legacy media has no reliable provenance: preserve every usable screenshot, OG or imported
      // image rather than guessing which kind it is. Invalid/one-pixel media does not block recovery.
      if (stored.has(card.id) && (availability.usable.has(card.id) || !availability.checked.has(card.id))) continue;
      if (isCardArchived(card, library.archives) || !isBackfillable(card.url)) {
        statuses[statusKey(card.id)] = {
          state: "blocked", updatedAt: now,
          error: "This reference is archived or its address is not eligible for a safe thumbnail visit.",
        };
        continue;
      }
      jobs[jobKey(card.id)] = backfillJobFor(card, now);
      statuses[statusKey(card.id)] = pendingState();
    }
    // Verified writes: if either throws, the version is never set and the scan retries on the next run.
    if (Object.keys(statuses).length) await persistRecordsAndConfirm({ ...jobs, ...statuses }, chrome.storage.local, "Backfill");
    await persistRecordsAndConfirm({ [BACKFILL_VERSION_KEY]: BACKFILL_VERSION }, chrome.storage.local, "Backfill version");
    return Object.keys(jobs).length;
  });
  if (created) { await ensureAlarm(true); kickQueue(); }
  return created;
}

// Close helper tabs left orphaned by a crash/restart mid-backfill, then clear their ownership so the
// job retries cleanly. Never closes a tab the user has since reused.
async function reconcileHelpers(): Promise<void> {
  for (const job of await readJobs()) {
    if (job.kind !== "backfill" || (job.helperTabId === undefined && !job.helperToken)) continue;
    try {
      if (job.helperTabId === undefined) {
        const blanks = (await chrome.tabs.query({})).filter(tab => tab.url === helperBlank(job));
        for (const tab of blanks) if (tab.id !== undefined) await closeHelper({ ...job, helperTabId: tab.id });
      } else await closeHelper(job);
      const reset = { ...job, helperTabId: undefined, helperToken: undefined, helperUrl: undefined,
        helperWindowId: undefined, helperGroupId: undefined, helperBrowserSessionId: undefined, helperReused: undefined };
      const captured = await hasCapturedThumbnail(job);
      if (captured) await persistRecordsAndConfirm({ [jobKey(job.cardId)]: reset }, chrome.storage.local, "Helper reconciliation");
      else await writeJob(reset);
    } catch (error) {
      await recordInterruption(job, error);
    }
  }
}

// Called on service worker startup and from the retry alarm: reconcile orphaned helpers, retry the
// version-gated one-shot upgrade backfill (a no-op once completed), then resume durable jobs.
export function resumeScreenshotQueue(): void {
  watchHelperInteraction();
  kickQueue();
}

let watchingHelpers = false;
function watchHelperInteraction(): void {
  if (watchingHelpers) return;
  watchingHelpers = true;
  chrome.tabs.onActivated.addListener(info => {
    activatedTabs.add(info.tabId);
    void readJobs().then(async jobs => {
      for (const job of jobs) {
        if (job.kind === "backfill" && job.helperTabId === info.tabId) await updateHelper(job, { helperReused: true });
      }
    }).catch(error => console.warn("Tab Hub: helper interaction state could not be recorded.", error));
  });
  chrome.tabs.onRemoved.addListener(tabId => activatedTabs.delete(tabId));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const [key, change] of Object.entries(changes)) {
      if (key.startsWith("card:") && change.newValue === undefined) {
        const id = key.slice("card:".length);
        void withCardMediaLock(id, async () => {
          if (!(await chrome.storage.local.get(key))[key]) await chrome.storage.local.remove(statusKey(id));
        }).catch(error => console.warn("Tab Hub: orphan thumbnail status cleanup is pending.", error));
      }
      if (key.startsWith(SCREENSHOT_JOB_PREFIX) && change.newValue !== undefined && change.oldValue === undefined) {
        const job = change.newValue as ScreenshotJob;
        void withCardMediaLock(job.cardId, async () => {
          const records = await chrome.storage.local.get([key, cardKey(job.cardId), statusKey(job.cardId), pendingDeletionKey]);
          if (records[key]?.createdAt !== job.createdAt || records[statusKey(job.cardId)] ||
            records[cardKey(job.cardId)]?.url !== job.url ||
            records[pendingDeletionKey]?.cardIds?.includes(job.cardId)) return;
          await persistRecordsAndConfirm({ [statusKey(job.cardId)]: pendingState() }, chrome.storage.local, "Pending thumbnail status");
        }).catch(error => console.warn("Tab Hub: pending thumbnail status could not be recorded; its job is retained.", error));
      }
    }
    if (area === "local" && Object.entries(changes).some(([key, value]) =>
      key.startsWith(BACKFILL_INTENT_PREFIX) && value.newValue !== undefined)) kickQueue();
  });
}

export function backfillIntentRecords(cardIds: string[]): Record<string, { cardId: string; createdAt: number }> {
  return Object.fromEntries([...new Set(cardIds)].map(cardId =>
    [`${BACKFILL_INTENT_PREFIX}${cardId}`, { cardId, createdAt: Date.now() }]));
}
