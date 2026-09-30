# Start here

**Read [SUMMARY.md](SUMMARY.md) first.** It records the actual version history, final status, evidence and remaining limitations.

## Try the rethink build

1. On `round-3`, run `npm ci && npm run build`.
2. Launch a new disposable Chromium profile. In `chrome://extensions`, enable Developer mode and load `.output/round-3-chrome-mv3` unpacked.
3. Open Tab Hub and use **More → Import** to select `fixtures/demo-library.tabhub`. This frozen synthetic library is also `process/round-2/r2-demo-library.tabhub`.
4. Try stacks, selection, full saves in the panel, close/Esc, `/` search, filters, and whole-page delete with Undo or Cmd/Ctrl+Z. Test saves using disposable tabs only.

The requested manifest is **0.3.0**. The preserved round-two build actually reports **0.4.0**; `v0.2.0` is an explicitly documented preservation alias. **Do not install this review downgrade into your live profile.** Do not overwrite `.output/chrome-mv3` or `.output/round-2-chrome-mv3`, which are separate installed builds.

On Mac the default commands use real Control+Shift+1/2/3/4 for group, tab, passage and region. Windows/Linux use Ctrl+Shift+1/2/3/4. Open Tab Hub is unbound by default; assign Control+Shift+5 in `chrome://extensions/shortcuts` if wanted. The popup displays Chrome's actual bindings.

## Reproduce the evidence

```bash
npm run typecheck
npm test
DESIGN_OUTPUT_DIR=process/round-3/screenshots npm run screenshots
RECORD_ROUND3=1 NATIVE_ROUND3=1 NATIVE_POPUP_ROUND3=1 \
  DESIGN_OUTPUT_DIR=process/round-3/screenshots \
  DESIGN_RECORDINGS_DIR=process/round-3/recordings \
  npx playwright test tests/e2e/round3-design.spec.ts \
  tests/e2e/native-shortcuts.spec.ts tests/e2e/native-popup.spec.ts --workers=1
```

Native tests open a separate headed Chromium, never the user's Chrome. Ordinary `npm test` skips explicitly opt-in native/recording/preservation and historical round-two capture generators; those required round-three checks are run separately.

## Restore the exact baseline

`releases/tab-hub-v0.2.0.zip` contains the preserved baseline's **0.4.0** manifest at its root. Extract into a new directory and load it in another disposable profile. The annotated `v0.2.0` tag points to `bcd65ee6273b5a14bf110f741346b1db224f1242`; no baseline source was relabeled or rewritten.

The archive provenance and SHA-256 values are in [baseline/provenance.json](baseline/provenance.json). Identical-library new before/after screenshots are in `baseline/` and `screenshots/`; these do not reconstruct missing historical demo recordings.

## Publication

The requested GitHub release and pull request are prepared locally but not published. Outgoing-content approval is required before sharing this branch or its assets. Nothing is merged into `main`, and no `v0.3.0` tag is created.

Proposed destination: `nagbharat92/tab-hub`, pull request from `round-3` into `main`.

Proposed title: `Round 3: rethink surfaces, stacks, panel and capture controls`

Proposed body:

> Implements the v0.3 rethink brief in an isolated review build: distinct surfaces, fixed-width responsive masonry, display-only title cleanup, visible animated stacks, aligned header/search, full uncropped saves in a closable side panel, and a compact keyboard-driven native popup.
>
> Preserves the exact round-two revision under the documented v0.2.0 alias and its original 0.4.0 manifest. The new 0.3.0 target is a review version, not a live downgrade.
>
> Review starts at process/round-3/SUMMARY.md. The handoff includes acceptance evidence, retained independent evaluations, synthetic screenshots and motion recordings. No personal Chrome profile was used.
>
> Do not merge or tag v0.3.0 before review.
