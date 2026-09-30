# Start here: Tab Hub planning handoff

This is a deliberately small snapshot of Tab Hub for product and design discussion. It contains **no source code**, dependencies, test traces, real saved-tab data or private backups.

**Product version:** 0.3.0

## Suggested reading order

1. `BRIEF.md`, `BRIEF-v0.2.md` and `BRIEF-v0.3.md` — original intent and the design deltas; v0.3 supersedes conflicting earlier rules
2. `SUMMARY.md` — current implementation and verified behavior
3. `HOW_IT_WORKS.md` — the current user-facing experience
4. `DECISIONS.md` — significant choices and alternatives already considered
5. `BLOCKERS.md` — current limits and user actions
6. `COMPETITIVE_CONTEXT.md` — short research takeaways
7. `screenshots/` — synthetic, privacy-safe UI states

## What to ask Claude

Act as a product and design thinking partner. Do not write code yet.

1. Summarize the product as it exists now.
2. Identify the most important UX, product and visual weaknesses.
3. Challenge assumptions where useful.
4. Propose prioritized improvements for the next version.
5. Ask only questions that materially affect those improvements.

After discussion, produce a **delta brief**, not a replacement for the original brief. Include:

- goals and non-goals
- exact user-facing changes
- revised workflows
- edge cases and failure behavior
- acceptance criteria
- design direction
- priorities
- decisions made and open questions

The finished delta brief can be handed back to the implementation agent.

## Current deletion behavior

The panel's single delete action hides the whole page and its saves immediately. It has a five-second undo toast and Cmd/Ctrl+Z; only after expiry are links and relevant local media permanently purged. Per-save delete controls are intentionally removed, although pending jobs from older versions still recover safely. Older downloaded backups can still contain deleted references. Items archived in version 0.2 remain in a transitional "Previously archived" filter until individually restored or deleted; an upgrade never erases them. Marking a URL with only an older archived copy creates a visible new reference instead of hiding the fragment.

## Important open product question

The user rejected a plan to automatically fill more cards with generic page images. This **does not solve recollection of the specific passage, image, transition or region** that justified saving a link. The existing thumbnail fallback is not the finished recall experience. Exploring preservation of the original page as encountered, with a way to select the meaningful fragment later, is a research direction—not an approved feature. Evaluate suggestions by fragment recall, one-action save reliability, local privacy and honest capture failures; do not optimize for picture count alone.

## Screenshot guide

- `01-library-light-laptop.png` — three-column fixed-width light library
- `02-library-dark-laptop.png` — the same archive in dark mode
- `03-panel-light-laptop.png` — full saves in the flush, closable panel
- `04-panel-dark-laptop.png` — lifted surfaces and panel in dark mode
- `05-stack-hover.png` — full-size backs visibly fanned on hover
