# Round 3 summary

**Stopped after:** the completed implementation, corrected evidence, passing independent visual review and local handoff. **The literal all-items stop condition is not fully met:** 131 of 135 Part 2 items pass; four small-window width/panel exceptions remain explicitly false with evidence. This is not a ceiling stop. The requested laptop/wide matrix passes all ten visual criteria.

Both ceiling fields were blank. There is no defined time or spend ceiling, and none is claimed.

## What changed

The rethink gives the page, cards, stack backs, placeholders and panel distinct semantic surfaces in both modes. Cards are about 260px wide, with three columns at 1440px and five at 1920px; opening the panel translates the existing grid and header without changing column count, card width or order. Known site suffixes are stripped only for display; raw titles and retained site metadata remain stored and searchable. Page titles are bounded to two lines, and 20px serif passages fade after seven lines.

Stacks use same-size blank back cards rotated in opposite directions. Hover lifts and lightly tilts the front, fanning the backs; reduced motion removes hover movement. Selection has a visible 2px accent stroke.

The panel is flush to the window's right, top and bottom at desktop widths. Close and Esc reverse the opening; switching cards crossfades content without reopening the panel. The header contains one page title, open, whole-page delete and close. Thread saves show timestamps and full uncropped images, regions or passages, not another card or repeated title. Imageless saves are omitted from mixed threads; a sole imageless save has a token-colored placeholder.

The native square popup is 240px wide with compact neutral-highlighted rows, real binding chips and keyboard navigation. Control+Shift+1–4 consistently save group, tab, selected text and region; Open has no default binding but can use an assigned fifth key. Undo and save-before-close safety remain intact.

## Preservation and versioning

The preserved round-two source is `bcd65ee6273b5a14bf110f741346b1db224f1242`, with actual manifest **0.4.0**. Annotated tag `v0.2.0` is a requested preservation alias, not a claim that this code shipped as 0.2.0. Its exact bundle is `releases/tab-hub-v0.2.0.zip`, reloaded in a disposable profile.

Round three targets requested manifest **0.3.0**, exclusively at `.output/round-3-chrome-mv3`. Neither live output folder, personal Chrome profile, nor `main` was modified. Do not use this review version as a live downgrade.

The same frozen synthetic archive was exported through the preserved baseline's UI, reimported there, and used for the new matrix and recordings. `fixtures/demo-library.tabhub` and `process/round-2/r2-demo-library.tabhub` are byte-identical. Provenance and checksums are in `baseline/provenance.json`.

## Evidence and review

The literal Part 2 inventory contains 135 acceptance items, including section headings and table headers. All items have existing evidence; 131 pass and four record the narrow-screen deviations rather than declaring them implemented. Screenshot measurements cover exact tones, widths, column counts, header spacing, selection and uncropped image ratios. Native-command evidence dispatches browser input with Mac native key codes; it does not call command listeners as a substitute for shortcuts.

The 104-PNG matrix covers light/dark at laptop/wide widths, all requested card and panel states, and reduced motion. Eleven MOV clips include the four preset commands, assigned Open, stack hover, panel lifecycle, delete/undo, slash search and actual Chrome-owned popup keyboard navigation. The real action-popup clip is an explicitly documented frame sequence captured from that native popup, not a desktop recording or invented flyout.

The first independent visual evaluation found overlong titles and a light region perimeter. Those were corrected. Its requests to remove inherited required controls or change the prescribed bottom-flowing image treatment were not adopted. The second fresh-context review passed all ten criteria, each scored 5, with no high-confidence failures. Every evaluation's immutable evidence is retained in `evaluator-rounds/`. A separate correctness review found no significant issues.

Full completed-build runs pass **32 unit tests and 59 regular browser tests**; seven artifact-generation/preservation tests are opt-in or historical, not removed product assertions. The separate final headed/native/motion run passes four checks, including the measured matrix again. Preservation was also exercised separately against the actual baseline bundle. Earlier failures and retries are retained in the logs. Type-checking passes.

## Limits and publication

The original v0.1 addendum, Siri references and original curated demo/recordings were not supplied. The new same-content synthetic comparison is real, but is not a reconstruction of those missing originals.

Below 748px there is not room for both a 260px card and 400px panel plus margins. The panel follows the one-column grid inline without covering it; narrower-than-card viewports shrink the card to avoid horizontal overflow. These explicit deviations are covered by reachability tests and documented in DECISIONS.md.

GitHub release publication and the PR remain pending outgoing-content approval. The local preservation tag, ZIP, fixture, branch and handoff are retained; nothing is merged and no v0.3.0 tag is created.
