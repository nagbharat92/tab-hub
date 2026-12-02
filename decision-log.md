# Tab Hub: decision log

Newest design decisions first. This index preserves and points to the existing
[DECISIONS.md](DECISIONS.md), which remains the detailed release/version record.
Do not treat an old requirement or old installed build as the latest design.
Exact correction timestamps are not fully available.

## Latest recorded feedback fixes: decision 26, October 4

- Rejected: the fixed 8:5 contained image frame and its gray bands. Replacement: natural-width-scaled images, a bounded continuation below the fold, and full media preserved.
- Rejected: excess passage-card bottom whitespace and minimum height. Replacement: equal padding and natural text-card height.
- Rejected: silent thumbnail loading or a skeleton that runs forever after failure. Replacement: honest finite pending/captured/failed/blocked states.
- Rejected: disabled saving for valid selections in permitted embedded pages. Replacement: shared selection inspection across allowed frames.
- Rejected: a nonsticky header. Replacement: an opaque sticky page-surface header.

## Preceding combined feedback: decision 24

- Rejected: three distinct card faces, stacked/fanned/tilted visuals, and a multi-card appearance for one region. Replacement: two flat faces and a count badge only for multiple intentional saves.
- Rejected: the sidebar opening for every card click. Replacement: one save opens the site; multiple saves open the thread.
- Rejected: a single-item removal menu. Replacement: the documented useful card context menu with scoped actions.
- Rejected: mismatched action-button treatments and absent menu hover/pressed feedback. Replacement: shared action anatomy and semantic state treatments.

## Earlier removal revision: decision 22

- Rejected: archiving that caused a new region to attach to a hidden old card.
  Replacement: explicit permanent deletion for new removal actions with the
  documented safety/confirmation behavior.
- Existing archived records remain historical user data; this decision never
  authorized automatic deletion on upgrade.

## Recovery limits

The audit did not establish exact per-change timestamps. Entries are ordered by
the existing decision sequence rather than invented times. The existing
candidate/output paths and release details in DECISIONS.md are authoritative.
