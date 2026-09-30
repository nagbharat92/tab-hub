# Round 3 changelog

Changes from preserved `bcd65ee` (actual round-two manifest 0.4.0, tagged under requested alias v0.2.0) to requested isolated rethink build 0.3.0.

- Add exact light/dark page, card, back-card, panel and placeholder tones; retain existing fonts and accent.
- Use fixed 260px masonry cards with resize-only column calculation and pre-reserved panel space.
- Strip known trailing site names for display, preserve searchable raw titles and capture optional site metadata.
- Bound card titles to two lines; reduce serif passages to 20px with seven-line fade.
- Make stack backs full-sized, blank, alternately rotated and visibly fanned on hover; retain reduced-motion behavior.
- Align header and grid through shared translation, use 40px spacing and `/` focus with a Kbd chip.
- Replace repeated card details with full uncropped save content in a flush 400px closable panel.
- Remove per-save delete controls; retain whole-page Undo, keyboard deletion and legacy recovery safeguards.
- Compact the square native popup to 240px, add neutral keyboard/pointer focus and binding-driven Kbd chips.
- Assign real Control+Shift+1–4 to group/tab/passage/region, with Open unbound and optionally assignable.
- Preserve exact baseline ZIP and frozen baseline-UI-exported synthetic archive; add same-content comparisons, new screenshot matrix, native command/popup evidence and MOV recordings.
- Keep all live Chrome data/output isolated; do not merge `main`, publish remotely or tag v0.3.0 before review.
