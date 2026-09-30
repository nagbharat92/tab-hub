# Tab Hub

Tab Hub is a private, local-first Chromium extension for saving tab groups, pages and the particular passages or regions worth remembering. It verifies a group save before closing the original tabs.

![A saved reference library](process/round-3/screenshots/arrival-grid-light-laptop.png)

## Try the round-three review build

```bash
npm ci
npm run build
```

In a **throwaway Chromium profile**, open `chrome://extensions`, enable Developer mode and **Load unpacked** from `.output/round-3-chrome-mv3`. This branch is a review build; it has **not** been installed in the user's Chrome profile or merged into `main`. Never rebuild the user's loaded `.output/chrome-mv3` or `.output/round-2-chrome-mv3` directories.

The requested manifest is **0.3.0**, below the actual round-two **0.4.0**. This is an isolated review target, not a live upgrade. The annotated `v0.2.0` preservation tag is a review-baseline alias, not a claim that a 0.2.0 manifest shipped. Its exact 0.4.0 bundle is `releases/tab-hub-v0.2.0.zip`.

The toolbar popup saves a group or tab, marks selected text or part of the visible page, and opens the hub. Its shortcut labels reflect Chrome's actual bindings. The hub shows one card per normalized page; the newest save is the face, while the side panel holds earlier page, passage and region saves. Search covers titles, sites, URLs, passages, and retained notes/guesses. Filters combine a browser group and a save type without changing stored groups.

Select a card for its full, uncropped thread. Close the panel with its last button or Esc. Open a save to return to its original page (native text fragment for passages, captured anchor for regions). The panel's single delete action removes the whole page and all its saves; **Deleted · Undo** and Cmd/Ctrl+Z restore it during the five-second undo window. Only after that window expires is it permanently removed. Existing pre-0.3 archived material remains in **Previously archived** until restored or explicitly deleted.

**More → Export/Import** manages complete, private `.tabhub` backups. An active undo window blocks backups so a pending deletion is not silently exported or restored. See [How it works](HOW_IT_WORKS.md) and [round-three handoff](process/round-3/SUMMARY.md).

## Develop and test

```bash
npm run dev
npm run typecheck
npm test
```

Playwright uses isolated disposable profiles. `npm run screenshots` imports the frozen synthetic `fixtures/demo-library.tabhub`; `RECORD_ROUND3=1` enables motion clips, `NATIVE_ROUND3=1` enables headful native-command evidence, and `NATIVE_POPUP_ROUND3=1` checks Chrome's actual action popup. No personal browser or desktop is recorded. Preservation checks use `BASELINE_EXTENSION` pointing to the detached baseline bundle, never the user's loaded output.

The tracked [`claude-handoff/`](claude-handoff/) is a separate, privacy-safe planning bundle generated from the current canonical documents and selected synthetic screenshots. After substantial changes, run `npm run handoff:claude` and `npm run handoff:check`.
