import { test, expect, chromium, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { newProfile, removeProfile, importBackupInHub, createGroup } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

test("actual disposable Chromium keyboard commands and custom popup binding", async () => {
  test.skip(!process.env.NATIVE_ROUND3);
  test.setTimeout(240_000);
  const profile = await newProfile();
  const fixture = await startFixtureServer();
  const destination = resolve(process.env.DESIGN_OUTPUT_DIR || "process/round-3/screenshots");
  const recordings = resolve(process.env.DESIGN_RECORDINGS_DIR || "process/round-3/recordings");
  await mkdir(destination, { recursive: true });
  await mkdir(recordings, { recursive: true });
  const extension = resolve(process.env.BASELINE_EXTENSION || ".output/feedback-fixes-chrome-mv3");
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: false, viewport: { width: 1440, height: 1000 },
    recordVideo: { dir: join(profile, "raw-videos"), size: { width: 1440, height: 1000 } },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-first-run"]
  });
  const attempts: unknown[] = [];
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const hub = await context.newPage();
    await hub.goto(`chrome-extension://${id}/hub.html`);
    await importBackupInHub(hub, resolve("fixtures/demo-library.tabhub"));
    await expect(hub.getByTestId("reference-card")).toHaveCount(18);
    const bindings = await worker.evaluate(() => chrome.commands.getAll());
    const expected: Record<string, string> = {
      "save-current-group": "⌃⇧1", "save-current-tab": "⌃⇧2", "mark-selected-text": "⌃⇧3", "mark-region": "⌃⇧4", "open-hub": ""
    };
    for (const [command, shortcut] of Object.entries(expected)) {
      expect(bindings.find(binding => binding.name === command)?.shortcut).toBe(shortcut);
    }
    const saveVideo = async (page: Page, name: string) => {
      await page.waitForTimeout(500);
      const video = page.video()!;
      await page.close();
      const webm = join(recordings, `r3-${name}.webm`);
      await video.saveAs(webm);
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", webm, "-c:v", "libx264", "-pix_fmt", "yuv420p", join(recordings, `r3-${name}.mov`)]);
    };
    const sourceFor = async (name: string) => {
      const source = await context.newPage();
      await source.goto(`${fixture.base}/no-preview?native=${name}`);
      await source.bringToFront();
      const tabId = await worker.evaluate(async address => (await chrome.tabs.query({ url: address }))[0]!.id!, source.url());
      await worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), tabId);
      return { source, tabId };
    };
    const strategies = [
      async (page: Page, digit: number) => page.keyboard.press(`Control+Shift+${digit}`),
      async (page: Page, digit: number) => page.keyboard.press(`Control+Shift+Digit${digit}`),
      async (page: Page, digit: number) => {
        await page.keyboard.down("Control"); await page.keyboard.down("Shift");
        await page.keyboard.press(`Digit${digit}`);
        await page.keyboard.up("Shift"); await page.keyboard.up("Control");
      },
      async (page: Page, digit: number) => {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 10, key: String(digit), code: `Digit${digit}`, windowsVirtualKeyCode: 48 + digit });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 10, key: String(digit), code: `Digit${digit}`, windowsVirtualKeyCode: 48 + digit });
        await cdp.detach();
      },
      async (page: Page, digit: number) => {
        const cdp = await context.newCDPSession(page);
        const native: Record<number, number> = { 1: 18, 2: 19, 3: 20, 4: 21, 5: 23 };
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 10, key: String(digit), code: `Digit${digit}`,
          windowsVirtualKeyCode: 48 + digit, nativeVirtualKeyCode: native[digit] });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 10, key: String(digit), code: `Digit${digit}`,
          windowsVirtualKeyCode: 48 + digit, nativeVirtualKeyCode: native[digit] });
        await cdp.detach();
      }
    ];
    const activate = async (page: Page, digit: number, proof: () => Promise<boolean>) => {
      for (const [index, strategy] of strategies.entries()) {
        await page.bringToFront();
        await strategy(page, digit);
        await new Promise(resolve => setTimeout(resolve, 700));
        const passed = await proof();
        attempts.push({ digit, attempt: index + 1, browserInputOnly: true, passed });
        if (passed) return true;
      }
      return false;
    };
    const tab = await sourceFor("tab");
    const tabPassed = await activate(tab.source, 2, () => worker.evaluate(async tabId =>
      !(await chrome.tabs.query({})).some(tab => tab.id === tabId), tab.tabId));
    expect(tabPassed, "Control+Shift+2 must save and close the disposable tab").toBe(true);
    if (tabPassed) await saveVideo(hub, "07-shortcut-tab");
    else await saveVideo(tab.source, "07-shortcut-tab-attempts");

    const passage = await sourceFor("text");
    await passage.source.locator("p").evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    });
    const textPassed = await activate(passage.source, 3, () => worker.evaluate(async address =>
      Object.entries(await chrome.storage.local.get(null)).some(([key, value]) => key.startsWith("card:") && value.url === address), passage.source.url()));
    expect(textPassed, "Control+Shift+3 must save the selected passage").toBe(true);
    await saveVideo(passage.source, textPassed ? "08-shortcut-text" : "08-shortcut-text-attempts");

    const region = await sourceFor("region");
    const regionPassed = await activate(region.source, 4, async () => Boolean(await region.source.locator("#tab-hub-region-overlay").count()));
    expect(regionPassed, "Control+Shift+4 must start the region selector").toBe(true);
    if (regionPassed) {
      await region.source.mouse.move(40, 130); await region.source.mouse.down();
      await region.source.mouse.move(310, 310, { steps: 12 }); await region.source.mouse.up();
      await expect(region.source.locator("#tab-hub-region-overlay")).toHaveCount(0);
    }
    await saveVideo(region.source, regionPassed ? "09-shortcut-region" : "09-shortcut-region-attempts");

    const group = await createGroup(worker, ["/no-preview?native=group", "/long-title?native=group"].map(path => fixture.base + path), "Shop");
    await expect.poll(() => context.pages().some(page => page.url().includes("native=group"))).toBe(true);
    const groupSource = context.pages().find(page => page.url().includes("native=group"))!;
    await worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), group.tabIds[0]!);
    const groupPassed = await activate(groupSource, 1, () => worker.evaluate(async tabIds =>
      !(await chrome.tabs.query({})).some(tab => tabIds.includes(tab.id!)), group.tabIds));
    expect(groupPassed, "Control+Shift+1 must save and close the disposable group").toBe(true);
    // Successful capture closes the source target; the receiving hub is the recorded outcome.
    const receiver = context.pages().find(page => page.url().includes("/hub.html"))!;
    if (groupPassed) await saveVideo(receiver, "06-shortcut-group");
    else await saveVideo(groupSource, "06-shortcut-group-attempts");

    const shortcuts = await context.newPage();
    await shortcuts.goto("chrome://extensions/shortcuts");
    await shortcuts.locator("cr-shortcut-input").first().waitFor({ timeout: 10_000 });
    const editor = shortcuts.locator("cr-shortcut-input");
    await writeFile(join(destination, "shortcut-editor-structure.json"), JSON.stringify(await editor.evaluateAll(elements =>
      elements.map(element => ({ outer: element.outerHTML, shadow: element.shadowRoot?.innerHTML }))), null, 2));
    const openRow = shortcuts.locator(".command-entry").filter({ hasText: "Open Tab Hub" });
    await openRow.getByRole("button", { name: "Edit shortcut Open Tab Hub for Tab Hub" }).click();
    await openRow.locator("input").press("Control+Shift+5");
    await expect.poll(async () => (await worker.evaluate(() => chrome.commands.getAll())).find(command => command.name === "open-hub")?.shortcut).toBe("⌃⇧5");
    const outside = await sourceFor("popup");
    for (const theme of ["light", "dark"]) for (const width of ["laptop", "wide"]) {
      await worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), outside.tabId);
      const popup = await context.newPage();
      await popup.setViewportSize({ width: width === "laptop" ? 1440 : 1920, height: 1000 });
      await worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), outside.tabId);
      await popup.goto(`chrome-extension://${id}/popup.html?scoutTheme=${theme}`);
      await expect(popup.getByRole("button", { name: /Save this tab/ })).toBeFocused();
      await expect(popup.getByRole("button", { name: /Open Tab Hub/ }).locator("kbd")).toHaveText("⌃⇧5");
      await popup.locator(".popup").screenshot({ path: join(destination, `popup-custom-5-${theme}-${width}.png`) });
      if (theme === "light" && width === "laptop") {
        await popup.waitForTimeout(450);
        await popup.keyboard.press("ArrowDown");
        await expect(popup.getByRole("button", { name: /Save part/ })).toBeFocused();
        await popup.waitForTimeout(450);
        await popup.keyboard.press("ArrowDown");
        await expect(popup.getByRole("button", { name: /Open Tab Hub/ })).toBeFocused();
        await popup.waitForTimeout(450);
        await popup.keyboard.press("Enter");
        await expect.poll(() => popup.isClosed()).toBe(true);
        const video = popup.video()!;
        const webm = join(recordings, "r3-05-keyboard-popup.webm");
        await video.saveAs(webm);
        execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", webm, "-c:v", "libx264", "-pix_fmt", "yuv420p", join(recordings, "r3-05-keyboard-popup.mov")]);
      } else await popup.close();
    }
    const openPassed = await activate(outside.source, 5, () => worker.evaluate(async () =>
      Boolean((await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url?.includes("/hub.html"))));
    expect(openPassed, "An assigned Control+Shift+5 must open the hub").toBe(true);
    await saveVideo(outside.source, openPassed ? "10-shortcut-open" : "10-shortcut-open-attempts");
    await writeFile(join(destination, "native-shortcuts.json"), JSON.stringify({ expected, bindings, attempts, tabPassed, textPassed, regionPassed, groupPassed, openPassed }, null, 2) + "\n");
  } finally {
    await writeFile(join(destination, "native-attempts.json"), JSON.stringify(attempts, null, 2) + "\n");
    await context.close(); await removeProfile(profile); await fixture.close();
  }
});
