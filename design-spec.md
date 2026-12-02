# Tab Hub: design spec

Status: proposed consolidation of project-specific audit corrections recovered
on 2026-10-08. Read `design-conventions`, [decision-log.md](decision-log.md),
and the existing [DECISIONS.md](DECISIONS.md) before work. This file does not
replace the existing release/version decisions or claim that every rule is
implemented in the currently loaded extension.

Source IDs refer to the proposed design-audit list. There are 7 retained source
rules. Shared state, spacing, and loading conventions are not repeated.

- **proposed [G23]:** Saved images use natural aspect-ratio height without artificial gray letterboxing; tall-image continuation folds at the card bottom while full media remains available.
- **proposed [G24]:** Passage cards have balanced padding without unexplained bottom whitespace.
- **proposed [H32]:** Use two flat faces, standard and passage, without stacked/fanned cards; show a simple intentional-save count only above one.
- **proposed [H33]:** The latest intentional save chooses the card face while earlier saves remain accessible.
- **proposed [I45]:** Keep the opaque hub header sticky and expose genuine thumbnail-pending states without endless skeletons after failure.
- **proposed [I46]:** A single-save card opens its site directly; multiple saves open the thread sidebar.
- **proposed [I48]:** Permitted text selections inside embedded pages remain savable and do not incorrectly leave Save text disabled.
