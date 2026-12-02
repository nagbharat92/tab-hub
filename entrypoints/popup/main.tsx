import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowUpRight, Crop, Layers3, Save, TextSelect } from "lucide-react";
import type { WorkerRequest, WorkerResponse } from "@/src/types";
import { Kbd } from "@/components/ui/kbd";
import { shortcutLabel } from "@/src/shortcuts";
import { readTabSelection, type TabSelection } from "@/src/selection";
import "@/assets/theme.css";
import "./popup.css";

function canMark(url?: string): boolean {
  if (!url) return false;
  try {
    const address = new URL(url);
    return (address.protocol === "https:" || address.protocol === "http:") &&
      address.hostname !== "chromewebstore.google.com" &&
      !(address.hostname === "chrome.google.com" && address.pathname.startsWith("/webstore"));
  } catch { return false; }
}

function Popup() {
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  const [group, setGroup] = useState<{ name: string; count: number }>();
  const [selection, setSelection] = useState<TabSelection>();
  const [shortcuts, setShortcuts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void chrome.commands.getAll().then(commands => setShortcuts(Object.fromEntries(
      commands.filter(command => command.shortcut).map(command => [command.name, command.shortcut ?? ""])
    ))).catch(cause => setError(`Could not read shortcuts: ${String(cause)}`));
    void chrome.tabs.query({ active: true, currentWindow: true }).then(async ([active]) => {
      if (!active || (active.pendingUrl ?? active.url)?.startsWith(chrome.runtime.getURL(""))) return;
      setTab(active);
      if (active.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
        const [savedGroup, members] = await Promise.all([
          chrome.tabGroups.get(active.groupId), chrome.tabs.query({ groupId: active.groupId })
        ]);
        setGroup({ name: savedGroup.title?.trim() || "Untitled group", count: members.length });
      }
      if (active.id !== undefined && canMark(active.url)) {
        try {
          setSelection(await readTabSelection(active.id));
        } catch (cause) {
          console.info("Tab Hub: this page did not permit selection inspection.", cause);
          setSelection(undefined);
        }
      }
    }).catch(cause => setError(`Could not inspect this tab: ${String(cause)}`)).finally(() => setReady(true));
  }, []);
  useEffect(() => {
    if (ready) list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [ready]);

  async function send(request: WorkerRequest) {
    setBusy(true);
    setError("");
    try {
      const response = await chrome.runtime.sendMessage<WorkerRequest, WorkerResponse>(request);
      if (!response.ok) throw new Error(response.error);
      window.close();
    } catch (cause) {
      setError(`${request.type === "start-region" ? "Could not start region capture" : "Save failed. Tabs remain open"}: ${String(cause)}`);
    } finally { setBusy(false); }
  }

  const allowed = canMark(tab?.url);
  const shortcut = (name: string) => shortcuts[name] ? <Kbd>{shortcutLabel(shortcuts[name]!)}</Kbd> : null;
  return <div ref={list} className="popup" aria-label="Tab Hub actions"
    onPointerMove={event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
      if (button && !button.disabled) button.focus();
    }}
    onKeyDown={event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>
    {tab?.id !== undefined && <>
      {group && <button className="group-action" type="button" disabled={busy} onClick={() => void send({ type: "capture-group", groupId: tab.groupId })}>
        <Layers3 size={16} aria-hidden="true" /><span>Save {group.name} · {group.count} {group.count === 1 ? "tab" : "tabs"}</span>
        {shortcut("save-current-group")}
      </button>}
      <button type="button" disabled={busy} onClick={() => void send({ type: "capture-tab", tabId: tab.id! })}>
        <Save size={16} aria-hidden="true" /><span>Save this tab</span>{shortcut("save-current-tab")}
      </button>
      <span className="popup-divider" aria-hidden="true" />
      <button type="button" disabled={busy || !allowed || !selection?.text}
        onClick={() => void send({ type: "mark-text", tabId: tab.id!, selectedText: selection?.text })}>
        <TextSelect size={16} aria-hidden="true" /><span>Save the text you selected</span>{shortcut("mark-selected-text")}
      </button>
      <button type="button" disabled={busy || !allowed} onClick={() => void send({ type: "start-region", tabId: tab.id! })}>
        <Crop size={16} aria-hidden="true" /><span>Save part of the page</span>{shortcut("mark-region")}
      </button>
      <span className="popup-divider" aria-hidden="true" />
    </>}
    <button type="button" disabled={busy} onClick={() => void send({ type: "open-hub" })}>
      <ArrowUpRight size={16} aria-hidden="true" /><span>Open Tab Hub</span>{shortcut("open-hub")}
    </button>
    {error && <p role="status" className="popup-error">{error}</p>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<Popup />);
