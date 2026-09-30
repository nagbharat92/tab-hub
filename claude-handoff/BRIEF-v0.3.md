# Tab Hub · Brief v0.3

Round 3: the rethink pass. Target build **v0.3.0**, starting from v0.2.0.

This file has two parts. Part 1 is how to run this round. Part 2 is what to change. Read both in full before you start.

**Versioning:** a brief carries the version of the build it targets. v0.1 produced v0.1.2, v0.2 produced v0.2.0, this v0.3 brief produces v0.3.0. The colour and typeface pass, previously called round 3, moves to a later version.

---

# Part 1 · Handoff prompt

You're picking up Tab Hub for round 3. Same setup as before: you work end to end with no human in the loop. Do not stop to ask questions. Everything you need is in the files listed below.

## Read first, in this order
1. BRIEF.md, the v0.1 project brief, and the v0.1 addendum
2. BRIEF-v0.2.md in `process/round-2/`
3. This file. Where it conflicts with anything earlier, this file wins.

Then read your own round 2 handoff (SUMMARY.md, DECISIONS.md, BLOCKERS.md, EVALUATION.md) so you know what you built and where it struggled.

## Step 0: preserve v0.2.0 before changing anything
- If v0.2.0 is not already tagged, tag the current state of the code as `v0.2.0`.
- Build it and save the output as `releases/tab-hub-v0.2.0.zip`. Attach it to a GitHub release if you can.
- Export the demo library from a v0.2.0 build as `process/round-2/r2-demo-library.tabhub`.
- Create a branch called `round-3` from that state. Do all work on it. Do not merge it into main.
- Create `process/round-3/` and copy this file into it.

It must be possible to reload v0.2.0 exactly as it is today.

## Order of work
1. Create `ACCEPTANCE.json` from Part 2: every section and table row becomes an item with `id`, `description`, `passes: false` and `evidence: []`.
2. Tokens and tone first (section 1). Everything else is judged on top of them.
3. Then the grid and cards, stacks, header, panel, popup.
4. Run the full test suite after each part. Same build-test-fix loop as before: never weaken a test to pass it, five attempts on any single failure before stubbing it and logging it in BLOCKERS.md.
5. Capture the screenshot matrix and recordings (end of Part 2).
6. Run the evaluator loop as in the v0.2 brief: a separate fresh-context review that sees only the criteria, screenshots and recordings. Up to five rounds.

## Ground rules
- Throwaway Chromium profiles only. Never install into or touch the user's Chrome profile.
- Use `fixtures/demo-library.tabhub` as the main data for every screenshot and recording, so rounds compare on identical content.
- When the brief is silent, choose the option with fewer visible elements, log it in DECISIONS.md, and keep going.
- The forbidden list from the v0.2 brief still applies.
- Nothing parked under "Out of scope" gets built.

## Ceiling
Time: `____`
Spend: `____`

Stop when every acceptance item has evidence and the evaluator passes, or when the ceiling is reached, whichever comes first.

## When you're done
- Put the handoff folder into `process/round-3/`: START_HERE.md, SUMMARY.md, DECISIONS.md, BLOCKERS.md, ACCEPTANCE.json, EVALUATION.md, CHANGELOG.md, `/screenshots`, `/recordings`.
- Commit on `round-3` and open a pull request into main if there is a remote. Do not merge and do not tag v0.3.0; that happens after review.
- SUMMARY.md is the first thing to read. Say plainly whether you stopped on the stop condition or the ceiling.

---

# Part 2 · What to change

## Why this round exists

v0.2.0 implemented the v0.2 brief faithfully, and it feels dull. Using it with real saves surfaced problems that only show up with real content: surfaces with almost no tone difference, stacks that read as shadows, cards too narrow for their titles, and a side panel that repeats the card you just clicked. This round fixes structure and legibility. It is not the colour pass.

The lens stays the same: **every pixel has to earn its place.**

---

## 1. Tones

A clear three-level surface system, so page, card and panel each read as their own surface. Rule: in light mode the thing you look at is the brightest thing on screen; in dark mode it is the most lifted. The page recedes either way.

| Token | Light | Dark |
|---|---|---|
| `page` | `#ECEAE5` | `#161616` |
| `card` | `#FFFFFF` | `#262626` |
| `card-back` (stack back cards) | `#F4F3F0` | `#1F1F1F` |
| `panel` | `#E3E1DB` | `#1C1C1C` |
| `placeholder-surface` | `#F4F3F0` | `#1F1F1F` |
| Card shadow | Soft and wide, about 6% black | None |
| Card hairline | None | 1px at about 6% white |

These are round 3 values in the existing token structure. A later version may recolour everything, so no component uses a raw value.

**Placeholders stay** for pages without an image, but their box uses `placeholder-surface`, never pure white. The pure white boxes in dark mode are the single most glaring thing in v0.2.0.

---

## 2. Grid and cards

### Width and columns

| Rule | Detail |
|---|---|
| Card width | Fixed at about 260px |
| Column count | As many columns as fit in the window width minus the panel's width and page margins. Minimum one |
| When it is calculated | On load and on window resize only |
| Opening the panel | Never changes the column count. The space for the panel is already reserved, and the grid slides as specified in v0.2 |

On a typical laptop this gives three columns. v0.2.0 squeezed four columns into the same space, leaving cards around 160px wide with four-line titles.

### Titles
- Strip a trailing site name from page titles when the part after `|`, `-`, `·`, an en dash or an em dash matches the domain or the site's name (from `og:site_name` or similar). "Birthday Calendar: Compare Rarity by Date | Birthday Traffic" becomes "Birthday Calendar: Compare Rarity by Date". "Social media - Claude" becomes "Social media".
- Never strip if what remains would be empty or a single word shorter than four characters.
- Keep the raw title in storage and in the search index.
- Card title one type step smaller than v0.2.0, so most titles fit in two lines at 260px.

### Passage cards
- Serif stays, at about 20px.
- Clamp at six or seven lines with a soft fade at the end.
- It must stay clearly distinct from page cards without being the loudest card in the grid.

### Selected state
The selected card shows a 2px stroke in the accent colour, following the card's curve. v0.2.0 shows no visible selection in the screenshots. This is the only link between the grid and what the panel shows, so it must be visible in light and dark.

---

## 3. Stacks

v0.2.0's back card is straight, narrower and only peeks out below, so it reads as a shadow. Replace it:

| Detail | Spec |
|---|---|
| Back card | Same size as the front card, sitting directly behind it, rotated around its centre so two corners peek out |
| Rotation at rest | Back card about 3 to 4°. With three or more saves, a second back card at the opposite angle |
| Front card | Straight at rest |
| Tone | `card-back` |
| Content | Back cards are blank shapes, never a second title or image |
| Alternation | Neighbouring stacks rotate in opposite directions |

### Hover

| Element | Motion |
|---|---|
| Front card of a stack | Lifts a few pixels, tilts about 1°, shadow deepens |
| Back cards | Fan out to about ±7° |
| Single cards | Lift only, no tilt |
| Timing | One soft spring for everything, about 250ms, settling back the same way |
| Reduced motion | Off. No lift, tilt or fan |

v0.2.0 shows no movement on hover at all. Verify it on a recording, not just in code.

---

## 4. Header

| Change | Detail |
|---|---|
| Alignment | The wordmark aligns with the grid's left edge. Search, filter and the more menu align with the grid's right edge. Header and grid share one column |
| Space above the grid | About 40px between the header and the first row of cards, down from about 100px |
| Search field | A quiet "Search" placeholder, and a `/` Kbd chip on the right side of the field. Pressing `/` anywhere in the hub focuses search |
| With the panel open | The header's right-side controls stay aligned with the grid area, not the window edge, since the panel covers the top right corner |

---

## 5. Side panel

This section replaces the panel layout from the v0.2 brief.

### Shape

| Detail | Spec |
|---|---|
| Size | Full height, flush to the top, right and bottom of the window, about 400px wide |
| Surface | `panel` token, no shadow |
| Edge | 1px hairline down the left side |
| Opening | Grid slides left, panel slides in a beat later, as before |
| Closing | A close button, and Esc. Plays the opening in reverse: panel slides out, grid slides back to centre, nothing selected |
| Switching cards | Crossfade the panel content. The panel does not slide again |

This reverses the v0.2 rule that the panel never closes. The other resets from v0.2 still apply: changing the search or filter, or deleting the last card, returns to the centred grid with no panel.

### Header row
Left: favicon, the page title (with the site name stripped, as in section 2), open arrow. Clicking opens the original page in a new tab.
Right: delete, then close. Close is always the last item.

### Delete
- **One delete button only**, in the panel header. It deletes the whole page and all its saves.
- Remove the per-save delete buttons from the thread entirely.
- Undo toasts, Cmd+Z and auto-selecting the next card work exactly as in v0.2.

### The thread
The panel shows the **full, uncropped version** of each save. The card crops, the panel doesn't.

| Save | In the panel |
|---|---|
| Page with an image | The full image, top to bottom, at panel width. No title |
| Region | The whole region as captured |
| Passage | The full passage, in the serif |
| Page without an image | Left out of the thread, since it would only repeat the header |

- Each save shows its time above it, and nothing else. No titles anywhere in the thread; the title appears once, in the panel header.
- Saves are ordered newest first and the thread scrolls.
- If a thread's only save is an imageless page, the panel shows the placeholder at panel width so it is never empty.
- Clicking any save still opens the live page at that spot, as specified in v0.2.

---

## 6. Popup

Keep Chrome's native popup. Its window stays square; do not attempt rounded corners or an in-page flyout.

### Size and shape

| Detail | Spec |
|---|---|
| Width | About 240px |
| Rows | 32px tall, 13px text, 16px icons |
| Padding | 4px around the list |
| Row highlight | 8px corner radius, so the rounding shows inside even though the window is square |
| Dividers | Hairline, 4px above and below |

### Order

```
[layers]  Save Shop · 6 tabs          ⌃⇧1    (only when the tab is in a group)
[save]    Save this tab               ⌃⇧2
─────────
[marker]  Save the text you selected  ⌃⇧3    (disabled without a selection)
[crop]    Save part of the page       ⌃⇧4
─────────
[arrow]   Open Tab Hub                ⌃⇧5    (only if the user has assigned it)
```

### Shortcuts
- Global keyboard commands, fixed per action, so the same key always does the same thing whether or not the group row is showing.
- Mac: real Control plus Shift (`MacCtrl+Shift+1` to `4`). Do not use Command: Cmd+Shift+3, 4 and 5 are macOS screenshot shortcuts. Windows and Linux: `Ctrl+Shift+1` to `4`.
- Chrome allows four suggested shortcuts, so 1 to 4 are preset and Open Tab Hub has none by default. The user can assign ⌃⇧5 in `chrome://extensions/shortcuts`.
- Display each shortcut in a shadcn `Kbd` chip, muted, on the right of its row. Read the actual bindings with `chrome.commands.getAll()` so the chips always match what the user has set. Hide the chip for any command with no binding.

### Focus
- The first enabled row is highlighted when the popup opens, with a neutral fill identical to the hover state. Not the accent colour and not a filled button.
- The highlight follows the arrow keys and the pointer. Enter triggers the highlighted row.

Everything else about the popup from v0.2 stands: no logo or tagline, disabled text and region saves on restricted pages, no confirmation after saving.

---

## Out of scope this round

| Parked | Why |
|---|---|
| Colour theme, final typefaces, brand character | A later version |
| Rounded or in-page popup | Decided against: Chrome owns the popup window, and it isn't the focus of the project |
| Live page in an iframe | Decided against |
| Reader view capture | Decided against for now |
| Full-page screenshot stitching | Decided against for now |
| Replacing placeholders with screenshots (on save or on revisit) | Later |
| Per-save delete | Removed on purpose |
| Notes as chat in the panel | Later |
| Save confirmations, custom passage highlight | Polish pass |

---

## Evaluator criteria for this round

All seven criteria from the v0.2 brief still apply. Add these three:

| Criterion | The question |
|---|---|
| **Surfaces** | In both modes, with colour removed, can you tell page, card and panel apart at a glance? Is anything pure white in dark mode? |
| **Stacks read as piles** | At rest, does a stack look like several cards, not one card with a shadow? Does hover visibly fan it? |
| **The panel adds something** | Does every panel state show more than the card did? Is any title or piece of content repeated? |

---

## Screenshot matrix

Light and dark, laptop width and wide monitor width:
arrival grid · grid with panel open · each card type · imageless page card with placeholder · stacks of two and three at rest and on hover · selected state · panel with a mixed thread · panel for a single passage · panel for an imageless page · header with search focused · popup inside a group with the first row highlighted · popup outside a group · popup with a custom ⌃⇧5 binding.

## Recordings

Name them `r3-<number>-<short-name>.mov` in `process/round-3/recordings/`:
stack hover · opening, switching and closing the panel · deleting from the panel with undo · pressing `/` to search · the popup driven by keyboard only · each global shortcut in use.
