# Independent round-three design evaluation

Reviewers receive only the design criteria, literal visual requirements, screenshots and recordings. They do not receive source, implementation explanations or build/test logs. Any criterion below 4 fails a round.

## Round 1: fails

Frozen evidence: `evaluator-rounds/round-1/screenshots/` and `evaluator-rounds/round-1/recordings/`.

| Criterion | Score |
|---|---:|
| Every pixel earns its place | 2 |
| The saves are the interface | 4 |
| Shape tells the type | 4 |
| Not assembled by a model | 4 |
| Craft | 2 |
| Motion | 4 |
| Faithful to the brief | 2 |
| Surfaces | 4 |
| Stacks read as piles | 4 |
| The panel adds something | 4 |

Findings before praise:

- Overlong page titles dominate cards in `arrival-grid-light-wide.png`; a pathological captured title is excessively tall in `r3-06-shortcut-group.mov` at 22 seconds.
- A white perimeter appears around a light region card in `region-card-light-laptop.png`.
- Reviewer requests remove the wordmark/filter/More and Export/Import, toolbar empty-state instruction (`r3-01-stack-hover.mov`, 0.12s) and Deleted/Undo (`r3-03-delete-undo.mov`, 1.52s); restore 16px bottom padding to page imagery/placeholders; and reduce an estimated 64px header gap.

Response: cap visible page titles to two lines without changing raw storage/search; remove the structural light-mode front-card border while keeping dark hairlines. Add explicit title-height and border assertions and regenerate evidence.

The remaining removal requests conflict with inherited explicit requirements: v0.2 sections 2/7/9 require the wordmark/filter/More, backup actions, Undo and empty-state sentence; v0.2 section 5 requires the inset image to flow past the card bottom. Those are not removed to manufacture a higher score. The measured gap is 40px to the first column; the inherited stagger offsets other columns. Round 1's scores remain unchanged. The next fresh review receives those literal inherited requirements explicitly.

The reviewer credited stable columns/widths, calm panel sequencing/crossfades, visible stack fans, selection/focus, fuller panel content and native popup keyboard navigation. White pixels in saved source artwork were correctly distinguished from dark UI placeholders. Reduced-motion stills and shortcut labels alone cannot certify timing or OS bindings; measured reduced-motion assertions and actual browser-input command evidence supplement them.

## Correctness review

A separate read-only review of the complete implementation diff reported no significant issues. This is not a substitute for the visual evaluator or a score increase.

## Round 2

**Passes.** A new fresh-context reviewer inspected the regenerated screenshots and motion evidence with all literal inherited requirements included. Frozen evidence is retained at `evaluator-rounds/round-2/`.

| Criterion | Score |
|---|---:|
| Every pixel earns its place | 5 |
| The saves are the interface | 5 |
| Shape tells the type | 5 |
| Not assembled by a model | 5 |
| Craft | 5 |
| Motion | 5 |
| Faithful to the brief | 5 |
| Surfaces | 5 |
| Stacks read as piles | 5 |
| The panel adds something | 5 |

No high-confidence failures. The reviewer cited distinct card silhouettes (`page-card`, `passage-card`, `region-card`); token-colored dark placeholders (`imageless-page-dark`); visible full-size piles and fanning (`stack-two/three/six-rest`, `stack-three-hover`); useful full imagery/passages without duplicate titles (`panel-full-page-*`, `panel-single-passage`); and panel sequencing/crossfades in `r3-02`. Pixel inspection distinguished saved crimson artwork from UI accent and confirmed both native popup separators.

Evidence limits remain: exact spring duration, reduced-motion suppression and actual key dispatch cannot be proved by stills/contact sheets alone. The measured matrix and native-command/action-popup assertions cover those limits rather than turning the reviewer into a code or test reviewer. The visual pass applies to the requested laptop/wide matrix; it does not waive the explicit small-window deviations in ACCEPTANCE.json.
