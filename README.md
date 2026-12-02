# Tab Hub

Tab Hub is a private, local-first Chromium extension for saving tab groups, pages and the particular passages or regions worth remembering. It verifies a group save before closing the original tabs.

![Flat cards and contained images](screenshots/combined-pass/flat-grid-light.png)

## Try the feedback-fixes candidate build

```bash
npm ci
npm run build
```

In a **throwaway Chromium profile**, open `chrome://extensions`, enable Developer mode and **Load unpacked** from `.output/feedback-fixes-chrome-mv3`. This `thumbnail-flat-cards` branch now builds manifest **0.3.2** with five feedback fixes. The currently installed 0.3.1 remains at `.output/next-pass-chrome-mv3`; do not overwrite it during testing. Nothing is merged into `main`.

The candidate adds `debugger` (to photograph inactive tabs locally through Chrome's DevTools transport; Chrome may show a debugging notice) and `alarms` (to resume pending jobs). References and jobs persist before capture starts, and the hub opens promptly. Missing older thumbnails use bounded temporary visits; helper scripts, frames and plugins are blocked to prevent automatic downloads, so dynamic pages may retain a limited preview. Original source-tab capture does not disable their scripts. Policy blocks are respected.

The 0.3.2 fixes read text selections from permitted embedded frames and editable fields, restore natural-ratio images with bottom bleed and a 320px preview ceiling, use compact 16px text-card padding, show real thumbnail loading/stopped states, and keep the header sticky. `TEST_HUGGINGFACE_SELECTION=1 npx playwright test tests/e2e/feedback-bugs.spec.ts` includes the supplied public Space reproduction; the local cross-origin iframe test always runs.

The toolbar popup saves a group or tab, marks selected text or part of the visible page, and opens the hub. Its shortcut labels reflect Chrome's actual bindings. The hub shows one flat card per normalized page; the newest intentional save chooses the card's face. A neutral count badge appears only when a page holds more than one intentional save. Search covers titles, sites, URLs, passages, and retained notes/guesses. Filters combine a browser group and a save type without changing stored groups.

A single-save card opens its original site directly in a new tab on click or Enter (passages keep their text-fragment anchor, regions their captured anchor). A card with more than one intentional save opens the uncropped side panel instead. Right-click any card for a Tab Hub menu (Open in new tab, Copy link, conditionally View saves / Copy text / Copy image, and Delete); other pages keep Chrome's native menu. Close the panel with its last button or Esc. The panel's three open/delete/close actions share one uniform size, spacing and hover/pressed treatment.

Delete a single-save page from its context menu or with Delete/Backspace while it is keyboard-focused; delete a multi-save page from the panel. **Deleted · Undo** and Cmd/Ctrl+Z restore it during the five-second undo window. Only after that window expires is it permanently removed. Existing pre-0.3 archived material remains in **Previously archived** until restored or explicitly deleted.

**More → Export/Import** manages complete, private `.tabhub` backups. An active undo window blocks backups so a pending deletion is not silently exported or restored. See [How it works](HOW_IT_WORKS.md) and [round-three handoff](process/round-3/SUMMARY.md).

## Develop and test

```bash
npm run dev
npm run typecheck
npm test
```

Playwright uses isolated disposable profiles. `npm run screenshots` captures the current light/dark flat-card and menu states using synthetic references. Historical round-three captures stay unchanged; they are not evidence for the new design. No personal browser or desktop is recorded. `screenshots.spec.ts` and `screenshots-safety.spec.ts` exercise actual local screenshot capture, retries, helper lifecycle and download protection.

Historical stack/three-face capture tests are opt-in: set `ROUND3_BASELINE_EXTENSION` to a preserved 0.3.0 unpacked directory when running `round3-design.spec.ts`. Current laptop/wide geometry and interaction states are measured against the candidate in `combined-ui.spec.ts`; a clean checkout does not depend on an installed older build.

The tracked [`claude-handoff/`](claude-handoff/) is a separate, privacy-safe planning bundle generated from the current canonical documents and selected synthetic screenshots. After substantial changes, run `npm run handoff:claude` and `npm run handoff:check`.
