import type { PageRectangle } from "./region-overlay";

export interface SelectionInfo {
  text: string;
  rect?: PageRectangle;
  focused: boolean;
  activeChildFrame: boolean;
  editable: boolean;
}

export interface TabSelection extends SelectionInfo {
  frameId: number;
}

interface FrameFocus {
  active: boolean;
  dispose: () => void;
}

type SelectionWindow = typeof globalThis & {
  tabHubSelectionFocus?: Map<string, FrameFocus>;
};

function prepareFrameFocus(token: string): void {
  const scope = globalThis as SelectionWindow;
  scope.tabHubSelectionFocus ??= new Map();
  let timer: ReturnType<typeof setTimeout>;
  const dispose = () => {
    window.removeEventListener("message", message);
    clearTimeout(timer);
    scope.tabHubSelectionFocus?.delete(token);
  };
  const state = { active: false, dispose };
  const message = (event: MessageEvent) => {
    if (window === window.top || event.source !== window.parent || event.data?.tabHubFrameFocus !== token) return;
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active instanceof HTMLIFrameElement && active.contentWindow) {
      active.contentWindow.postMessage({ tabHubFrameFocus: token }, "*");
    } else state.active = true;
  };
  scope.tabHubSelectionFocus.set(token, state);
  window.addEventListener("message", message);
  timer = setTimeout(dispose, 1500);
}

// Only a nonce crosses frame boundaries; selected text stays in Chrome's isolated extension world.
function startFrameFocus(token: string): void {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (active instanceof HTMLIFrameElement && active.contentWindow) {
    active.contentWindow.postMessage({ tabHubFrameFocus: token }, "*");
  } else {
    const state = (globalThis as SelectionWindow).tabHubSelectionFocus?.get(token);
    if (state) state.active = true;
  }
}

async function readFrameSelection(token: string): Promise<SelectionInfo> {
  const state = (globalThis as SelectionWindow).tabHubSelectionFocus?.get(token);
  const deadline = Date.now() + 200;
  while (state && !state.active && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const focused = state?.active === true;
  state?.dispose();
  if (!focused) return { text: "", focused: false, activeChildFrame: false, editable: false };
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const editable = active instanceof HTMLTextAreaElement ||
    active instanceof HTMLInputElement && ["text", "search", "url", "email", "tel"].includes(active.type);
  if (editable && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
    const start = active.selectionStart;
    const end = active.selectionEnd;
    return {
      text: start !== null && end !== null && start < end ? active.value.slice(start, end).trim() : "",
      focused, activeChildFrame: false, editable: true,
    };
  }
  if (active instanceof HTMLInputElement) {
    return { text: "", focused, activeChildFrame: false, editable: false };
  }
  const selection = document.getSelection();
  const text = selection?.toString().trim() ?? "";
  const box = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : undefined;
  return {
    text, focused, activeChildFrame: active instanceof HTMLIFrameElement,
    editable: false,
    rect: box && box.width > 0 && box.height > 0
      ? { x: box.x, y: box.y, width: box.width, height: box.height, viewportWidth: innerWidth, viewportHeight: innerHeight }
      : undefined,
  };
}

export async function readTabSelection(tabId: number): Promise<TabSelection | undefined> {
  const token = crypto.randomUUID();
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true }, func: prepareFrameFocus, args: [token],
  });
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] }, func: startFrameFocus, args: [token],
  });
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true }, func: readFrameSelection, args: [token],
  });
  const focused = results.find(({ result }) => result?.focused);
  return focused?.result?.text ? { ...focused.result, frameId: focused.frameId } : undefined;
}
