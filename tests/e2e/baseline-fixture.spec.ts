import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { launch, newProfile, removeProfile, importBackupInHub } from "./helpers";

test("the preserved baseline reloads the frozen UI-exported synthetic library", async () => {
  test.skip(!process.env.BASELINE_EXTENSION);
  const profile = await newProfile();
  const opened = await launch(profile);
  try {
    const page = await opened.context.newPage();
    await page.goto(`chrome-extension://${opened.id}/hub.html?scoutTheme=light`);
    expect(await opened.worker.evaluate(() => chrome.runtime.getManifest().version)).toBe("0.4.0");
    const archive = await readFile("fixtures/demo-library.tabhub");
    expect(archive.equals(await readFile("process/round-2/r2-demo-library.tabhub"))).toBe(true);
    const provenance = JSON.parse(await readFile("process/round-3/baseline/provenance.json", "utf8"));
    expect(createHash("sha256").update(archive).digest("hex")).toBe(provenance.demoSha256);
    const zip = await readFile("releases/tab-hub-v0.2.0.zip");
    expect(createHash("sha256").update(zip).digest("hex")).toBe(provenance.baselineZipSha256);
    const built = unzipSync(zip);
    expect(JSON.parse(strFromU8(built["manifest.json"]!)).version).toBe("0.4.0");
    await importBackupInHub(page, resolve("fixtures/demo-library.tabhub"));
    await expect(page.getByTestId("reference-card")).toHaveCount(18);
    const records = await page.evaluate(() => chrome.storage.local.get(null));
    const manifest = JSON.parse(strFromU8(unzipSync(archive)["manifest.json"]!));
    expect(manifest.cards).toHaveLength(18);
    for (const card of manifest.cards) expect(records[`card:${card.id}`]).toEqual(card);
  } finally { await opened.context.close(); await removeProfile(profile); }
});
