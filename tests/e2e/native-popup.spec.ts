import { test, expect, chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import { newProfile, removeProfile, importBackupInHub, createGroup } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

test("Chrome-owned popup is square, correctly focused, remappable, and keyboard driven", async () => {
  test.skip(!process.env.NATIVE_POPUP_ROUND3);
  test.setTimeout(90_000);
  const profile = await newProfile();
  const extension = resolve(process.env.BASELINE_EXTENSION || ".output/feedback-fixes-chrome-mv3");
  const destination = resolve(process.env.DESIGN_OUTPUT_DIR || "process/round-3/screenshots");
  const recordings = resolve(process.env.DESIGN_RECORDINGS_DIR || "process/round-3/recordings");
  await mkdir(destination, { recursive: true }); await mkdir(recordings, { recursive: true });
  const fixture = await startFixtureServer();
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: false,
    args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`, "--no-first-run"]
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${id}/hub.html`);
    await importBackupInHub(hub, resolve("fixtures/demo-library.tabhub"));
    await expect(hub.getByTestId("reference-card")).toHaveCount(18);
    const group = await createGroup(worker, [fixture.base + "/no-preview", fixture.base + "/huge"], "Shop");
    const editor = await context.newPage();
    await editor.goto("chrome://extensions/shortcuts");
    const row = editor.locator(".command-entry").filter({ hasText: "Open Tab Hub" });
    await row.getByRole("button", { name: "Edit shortcut Open Tab Hub for Tab Hub" }).click();
    await row.locator("input").press("Control+Shift+5");
    await expect.poll(async () => (await worker.evaluate(() => chrome.commands.getAll())).find(command => command.name === "open-hub")?.shortcut).toBe("⌃⇧5");
    await editor.close();
    const browser = await context.browser()!.newBrowserCDPSession();
    let sequence = 0;
    let sessionId = "";
    const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
    browser.on("Target.receivedMessageFromTarget", event => {
      if (event.sessionId !== sessionId) return;
      const message = JSON.parse(event.message);
      if (!message.id) return;
      const request = waiting.get(message.id);
      if (!request) return;
      waiting.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result);
    });
    const call = (method: string, params: unknown = {}): Promise<any> => new Promise((resolve, reject) => {
      const requestId = ++sequence;
      waiting.set(requestId, { resolve, reject });
      void browser.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: requestId, method, params }) }).catch(reject);
    });
    const evidence: unknown[] = [];
    for (const theme of ["light", "dark"]) for (const width of ["laptop", "wide"]) {
      await worker.evaluate(async tabId => {
        const tab = await chrome.tabs.get(tabId);
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.update(tabId, { active: true });
        await Promise.race([
          chrome.action.openPopup({ windowId: tab.windowId }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Native popup did not open.")), 10_000))
        ]);
      }, group.tabIds[0]!);
      const targets = (await browser.send("Target.getTargets")).targetInfos;
      const target = targets.find(target => target.url === `chrome-extension://${id}/popup.html`);
      if (!target) throw new Error("Chrome did not expose its popup target.");
      sessionId = (await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: false })).sessionId;
      await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await call("Page.reload");
      await new Promise(resolve => setTimeout(resolve, 500));
      const measured = (await call("Runtime.evaluate", { expression: `JSON.stringify({
        focus: document.activeElement.textContent, width: document.body.clientWidth,
        radius: getComputedStyle(document.body).borderRadius,
        theme: document.documentElement.dataset.theme,
        custom: [...document.querySelectorAll('button')].find(button => button.textContent.includes('Open Tab Hub')).querySelector('kbd').textContent
      })`, returnByValue: true })).result.value;
      const metrics = JSON.parse(measured);
      expect(metrics.width).toBe(240); expect(metrics.radius).toBe("0px");
      expect(metrics.focus).toContain("Save Shop"); expect(metrics.custom).toBe("⌃⇧5"); expect(metrics.theme).toBe(theme);
      const screen = await call("Page.captureScreenshot", { format: "png" });
      await writeFile(join(destination, `native-popup-custom-5-${theme}-${width}.png`), Buffer.from(screen.data, "base64"));
      evidence.push({ theme, width, actualChromeActionPopup: true, ...metrics });
      if (theme === "light" && width === "laptop") {
        const frames = join(profile, "native-popup-frames");
        await mkdir(frames);
        const snap = async (index: number) => {
          const frame = await call("Page.captureScreenshot", { format: "png" });
          await writeFile(join(frames, `${index}.png`), Buffer.from(frame.data, "base64"));
        };
        const key = async (key: string, code: number) => {
          await call("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: code });
          await call("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
          await new Promise(resolve => setTimeout(resolve, 450));
        };
        await snap(1);
        await key("ArrowDown", 40); await snap(2);
        expect((await call("Runtime.evaluate", { expression: "document.activeElement.textContent", returnByValue: true })).result.value).toContain("Save this tab");
        await key("ArrowDown", 40); await snap(3);
        expect((await call("Runtime.evaluate", { expression: "document.activeElement.textContent", returnByValue: true })).result.value).toContain("Save part of the page");
        await key("ArrowDown", 40); await snap(4);
        expect((await call("Runtime.evaluate", { expression: "document.activeElement.textContent", returnByValue: true })).result.value).toContain("Open Tab Hub");
        await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter",
          windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 36, text: "\r", unmodifiedText: "\r" });
        await expect.poll(async () => (await browser.send("Target.getTargets")).targetInfos.some(target => target.url === `chrome-extension://${id}/popup.html`)).toBe(false);
        // A frame sequence of the real native popup, not a synthetic HTML flyout or desktop capture.
        execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-framerate", "2", "-i", join(frames, "%d.png"),
          "-c:v", "libx264", "-pix_fmt", "yuv420p", join(recordings, "r3-11-native-popup-keyboard.mov")]);
      } else {
        await call("Runtime.evaluate", { expression: "window.close()" });
      }
    }
    await browser.detach();
    await writeFile(join(destination, "native-popup.json"), JSON.stringify(evidence, null, 2) + "\n");
  } finally { await context.close(); await removeProfile(profile); await fixture.close(); }
});
