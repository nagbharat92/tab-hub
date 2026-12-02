import { test, expect, chromium, type Page, type BrowserContext } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import { launch, newProfile, removeProfile, importBackupInHub, createGroup } from "./helpers";
import { startFixtureServer } from "../fixtures/pages";

const destination = resolve(process.env.DESIGN_OUTPUT_DIR || "test-results/round3-design");
const archive = resolve("fixtures/demo-library.tabhub");
const sites = ["studio.example", "archive.design", "notes.example", "visual.test", "portfolio.example", "research.test"];
const card = (page: Page, index: number) => page.locator(`[data-thread-id="https://${sites[index % sites.length]}/reference/${index + 1}"]`);

async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => page.locator("img:not([src*='_favicon'])").evaluateAll(images =>
    images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await page.waitForTimeout(430);
}

async function demo(page: Page, id: string, theme = "light") {
  await page.goto(`chrome-extension://${id}/hub.html?scoutTheme=${theme}`);
  await importBackupInHub(page, archive);
  await expect(page.getByTestId("reference-card")).toHaveCount(18);
  await page.mouse.move(0, 0);
  await settled(page);
}

test("round-three frozen-archive visual and measured matrix", async () => {
  test.skip(!process.env.ROUND3_BASELINE_EXTENSION, "Historical three-face/stack matrix; current geometry is checked in combined-ui.spec.ts.");
  test.setTimeout(240_000);
  await mkdir(destination, { recursive: true });
  const profile = await newProfile();
  // Frozen round-three (0.3.0) faithfulness matrix: validate the historical build it documents.
  const opened = await launch(profile, resolve(process.env.ROUND3_BASELINE_EXTENSION || ".output/round-3-chrome-mv3"));
  const fixture = await startFixtureServer();
  const measurements: unknown[] = [];
  try {
    for (const theme of ["light", "dark"]) for (const width of ["laptop", "wide"]) {
      const page = await opened.context.newPage();
      await page.setViewportSize({ width: width === "laptop" ? 1440 : 1920, height: 1000 });
      await demo(page, opened.id, theme);
      const screenshot = async (name: string) => {
        await settled(page);
        await page.screenshot({ path: join(destination, `${name}-${theme}-${width}.png`), animations: "disabled" });
      };
      await screenshot("arrival-grid");
      const before = await page.locator(".masonry-column").count();
      expect(before).toBe(width === "laptop" ? 3 : 5);
      const initial = await card(page, 6).boundingBox();
      expect(initial?.width).toBe(260);
      const header = await page.locator(".masthead").boundingBox();
      const grid = await page.locator(".gallery-grid").boundingBox();
      const first = await page.locator(".masonry-column").first().locator(".reference-card").first().boundingBox();
      expect(header?.x).toBe(grid?.x);
      expect(first!.y - (header!.y + header!.height)).toBe(40);
      const tones = await page.evaluate(() => {
        const styles = getComputedStyle(document.documentElement);
        return Object.fromEntries(["page", "card", "card-back", "panel", "placeholder-surface"].map(name =>
          [name, styles.getPropertyValue(`--${name}`).trim().toUpperCase().replace(/^#([0-9A-F]{3})$/,
            (_, hex: string) => `#${[...hex].map(character => character + character).join("")}`)]));
      });
      expect(tones).toEqual(theme === "light" ?
        { page: "#ECEAE5", card: "#FFFFFF", "card-back": "#F4F3F0", panel: "#E3E1DB", "placeholder-surface": "#F4F3F0" } :
        { page: "#161616", card: "#262626", "card-back": "#1F1F1F", panel: "#1C1C1C", "placeholder-surface": "#1F1F1F" });
      const titleGeometry = await page.locator(".face-title").evaluateAll(elements => elements.map(element => {
        const style = getComputedStyle(element);
        return { height: element.clientHeight, lineHeight: parseFloat(style.lineHeight), clamp: style.webkitLineClamp };
      }));
      expect(titleGeometry.length).toBeGreaterThan(0);
      for (const title of titleGeometry) {
        expect(title.clamp).toBe("2");
        expect(title.height).toBeLessThanOrEqual(Math.ceil(title.lineHeight * 2));
      }
      expect(await card(page, 3).evaluate(element => getComputedStyle(element).borderWidth))
        .toBe(theme === "light" ? "0px" : "1px");
      for (const [name, index] of [
        ["page-card", 0], ["imageless-page", 1], ["passage-card", 2], ["region-card", 3],
        ["stack-two-rest", 4], ["stack-three-rest", 5], ["stack-six-rest", 6], ["long-title", 7], ["long-passage", 8]
      ] as const) {
        const element = card(page, index).locator("..");
        await element.evaluate(element => element.scrollIntoView({ block: "center" }));
        await settled(page);
        const bounds = (await element.boundingBox())!;
        await page.screenshot({ path: join(destination, `${name}-${theme}-${width}.png`), animations: "disabled",
          clip: { x: Math.max(0, bounds.x - 16), y: Math.max(0, bounds.y - 16), width: bounds.width + 32, height: bounds.height + 32 } });
      }
      for (const [name, index] of [["stack-two-hover", 4], ["stack-three-hover", 5]] as const) {
        await card(page, index).hover();
        await settled(page);
        const motion = await card(page, index).evaluate(element => {
          const front = new DOMMatrix(getComputedStyle(element).transform);
          const back = new DOMMatrix(getComputedStyle(element.parentElement!, "::before").transform);
          return { frontAngle: Math.atan2(front.b, front.a) * 180 / Math.PI, lift: front.f,
            backAngle: Math.atan2(back.b, back.a) * 180 / Math.PI };
        });
        expect(Math.abs(motion.frontAngle)).toBeCloseTo(1, 1);
        expect(motion.lift).toBeCloseTo(-4, 1);
        expect(Math.abs(motion.backAngle)).toBeCloseTo(7, 1);
        await screenshot(name);
      }
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await card(page, 6).click();
      await page.mouse.move(0, 0);
      await expect(page.locator(".thread-panel")).toBeVisible();
      await expect(page.locator(".panel-save")).toHaveCount(6);
      await screenshot("grid-with-panel");
      await screenshot("selected-state");
      await screenshot("panel-mixed-thread");
      expect(await page.locator(".masonry-column").count()).toBe(before);
      const selected = await card(page, 6).boundingBox();
      expect(selected?.width).toBe(initial?.width);
      expect(selected?.x).toBeCloseTo(initial!.x - 200, 0);
      const panel = await page.locator(".thread-panel").boundingBox();
      expect(panel).toMatchObject({ width: 400, y: 0, height: 1000 });
      expect(await page.getByRole("button", { name: /^Delete save/ }).count()).toBe(0);
      const stroke = await card(page, 6).evaluate(element => getComputedStyle(element, "::after").borderWidth);
      expect(stroke).toBe("2px");
      await card(page, 8).click();
      await settled(page);
      await expect(page.locator(".panel-save")).toHaveCount(1);
      await expect(page.locator(".panel-passage")).toHaveText(/A long passage/);
      expect(await page.locator(".panel-passage").evaluate(element => getComputedStyle(element).webkitLineClamp)).toBe("none");
      await screenshot("panel-single-passage");
      await card(page, 1).click();
      await expect(page.locator(".panel-placeholder")).toBeVisible();
      await screenshot("panel-imageless");
      await card(page, 0).click();
      await expect(page.locator(".panel-image")).toBeVisible();
      await settled(page);
      const imageRatio = await page.locator(".panel-image").evaluate(image => {
        const img = image as HTMLImageElement;
        return { natural: img.naturalWidth / img.naturalHeight, rendered: img.clientWidth / img.clientHeight,
          fit: getComputedStyle(img).objectFit, height: img.clientHeight };
      });
      expect(imageRatio.rendered).toBeCloseTo(imageRatio.natural, 2);
      expect(imageRatio.height).toBeGreaterThan(800);
      await screenshot("panel-full-page-image");
      await page.locator(".thread-panel").evaluate(element => { element.scrollTop = element.scrollHeight; });
      await screenshot("panel-full-page-bottom");
      await page.getByRole("button", { name: "Close panel" }).click();
      await expect(page.locator(".thread-panel")).toBeHidden();
      await page.keyboard.press("/");
      await expect(page.getByRole("searchbox")).toBeFocused();
      await screenshot("focused-search");
      await page.getByRole("searchbox").fill("/");
      await expect(page.getByRole("searchbox")).toHaveValue("/");
      await page.getByRole("searchbox").fill("");
      await page.getByRole("searchbox").blur();
      await page.emulateMedia({ reducedMotion: "reduce" });
      const rest = await card(page, 5).evaluate(element => getComputedStyle(element).transform);
      await card(page, 5).hover();
      expect(await card(page, 5).evaluate(element => getComputedStyle(element).transform)).toBe(rest);
      await screenshot("reduced-motion-stack");
      await card(page, 5).click();
      await screenshot("reduced-motion-panel");
      await page.keyboard.press("Escape");
      await expect(page.locator(".thread-panel")).toBeHidden();
      measurements.push({ theme, width, columns: before, cardWidth: initial?.width, header, grid, headerCardGap: 40, tones, panel, stroke, imageRatio });
      await page.close();

      const group = await createGroup(opened.worker, ["/no-preview", "/huge", "/long-title", "/broken-preview", "/blocked-frame", "/broken-favicon"]
        .map(path => fixture.base + path), "Shop");
      await opened.worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), group.tabIds[0]!);
      const popup = await opened.context.newPage();
      await opened.worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), group.tabIds[0]!);
      // A popup document in a controlled target permits clean, window-only evidence without desktop capture.
      await popup.goto(`chrome-extension://${opened.id}/popup.html?scoutTheme=${theme}`);
      await expect(popup.getByRole("button", { name: /Save Shop/ })).toBeFocused();
      await popup.locator(".popup").screenshot({ path: join(destination, `popup-group-${theme}-${width}.png`) });
      await popup.close();
      await opened.worker.evaluate(async tabId => {
        await chrome.tabs.ungroup(tabId);
        await chrome.tabs.update(tabId, { active: true });
      }, group.tabIds[0]!);
      const single = await opened.context.newPage();
      await opened.worker.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), group.tabIds[0]!);
      await single.goto(`chrome-extension://${opened.id}/popup.html?scoutTheme=${theme}`);
      await expect(single.getByRole("button", { name: /Save this tab/ })).toBeFocused();
      await expect(single.getByRole("button", { name: /Save the text/ })).toBeDisabled();
      await single.locator(".popup").screenshot({ path: join(destination, `popup-nongroup-${theme}-${width}.png`) });
      await single.close();
      await opened.worker.evaluate(tabIds => chrome.tabs.remove(tabIds), group.tabIds);
    }
    await writeFile(join(destination, "measurements.json"), JSON.stringify(measurements, null, 2) + "\n");
  } finally { await opened.context.close(); await removeProfile(profile); await fixture.close(); }
});

test("round-three motion clips use the same imported archive", async () => {
  test.skip(!process.env.RECORD_ROUND3 || !process.env.ROUND3_BASELINE_EXTENSION);
  test.setTimeout(180_000);
  const profile = await newProfile();
  const recordings = resolve(process.env.DESIGN_RECORDINGS_DIR || "process/round-3/recordings");
  await mkdir(recordings, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1440, height: 1000 },
    recordVideo: { dir: join(profile, "raw-videos"), size: { width: 1440, height: 1000 } },
    args: [`--disable-extensions-except=${resolve(process.env.ROUND3_BASELINE_EXTENSION || ".output/round-3-chrome-mv3")}`, `--load-extension=${resolve(process.env.ROUND3_BASELINE_EXTENSION || ".output/round-3-chrome-mv3")}`, "--no-first-run"]
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const clip = async (name: string, action: (page: Page) => Promise<void>) => {
      const page = await context.newPage();
      await demo(page, id);
      await action(page);
      await page.waitForTimeout(500);
      const video = page.video()!;
      await page.close();
      const webm = join(recordings, `r3-${name}.webm`);
      await video.saveAs(webm);
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", webm, "-c:v", "libx264", "-pix_fmt", "yuv420p", join(recordings, `r3-${name}.mov`)]);
    };
    await clip("01-stack-hover", async page => {
      await page.mouse.move(0, 0); await page.waitForTimeout(600);
      for (const index of [4, 5, 6]) {
        await card(page, index).hover(); await page.waitForTimeout(650);
        await page.mouse.move(0, 0); await page.waitForTimeout(650);
      }
    });
    await clip("02-panel-open-switch-close", async page => {
      for (const index of [6, 8, 1, 0]) { await card(page, index).click(); await settled(page); }
      await page.locator(".thread-panel").evaluate(element => { element.scrollTop = element.scrollHeight; });
      await page.waitForTimeout(650);
      await page.getByRole("button", { name: "Close panel" }).click(); await page.waitForTimeout(650);
      await card(page, 6).click(); await page.waitForTimeout(650);
      await page.keyboard.press("Escape"); await page.waitForTimeout(650);
    });
    await clip("03-delete-undo", async page => {
      await card(page, 6).click(); await settled(page);
      await page.locator(".panel-delete").click(); await settled(page);
      await page.getByRole("button", { name: "Undo" }).hover(); await page.waitForTimeout(800);
      await page.keyboard.press("ControlOrMeta+z"); await settled(page);
      await expect(card(page, 6)).toBeVisible();
    });
    await clip("04-slash-search", async page => {
      await page.keyboard.press("/"); await page.waitForTimeout(500);
      await page.keyboard.type("Birthday Traffic", { delay: 110 });
      await expect(page.getByTestId("reference-card")).toHaveCount(1); await settled(page);
      await page.getByRole("searchbox").fill("");
    });
  } finally { await context.close(); await removeProfile(profile); }
});
