# How Tab Hub works

Tab Hub saves reference tabs deliberately; it does not collect or close every open group automatically. Everything is stored in this browser profile, without an account, server, hosted AI or sync.

## Save from the toolbar

Open the popup while viewing a page. When the tab belongs to a group, **Save [group name] · [number] tabs** saves every tab in that group. **Save this tab** saves only the current one. Tab Hub writes and reads back every record, then closes only tabs that still match what it saved; failures and tabs that navigate during capture stay open. The hub opens or reuses its existing tab.

Select text first to enable **Save the text you selected**. Choose **Save part of the page** to drag a visible rectangle; the popup closes before the drag. Press Esc to cancel. A failed crop stays on the page with its error until dismissed. Marking a fragment does not close its source tab, and an unsaved page gains a new reference. The context menu also offers these actions. Protected browser pages can be saved as links, but cannot be marked or inspected.

The popup reads actual Chrome bindings. Real Control+Shift+1 saves the group, 2 the tab, 3 the selected text and 4 starts region capture (Mac uses Control, not Command). Open Tab Hub has no default; assign Control+Shift+5 in `chrome://extensions/shortcuts` if wanted. The first enabled row is focused; arrows, pointer and Enter follow that row.

## Find the page and its saved pieces

The hub has quiet search (press `/`), **Filter** and **More** for Export/Import. It shows one card per normalized page, ordered by newest visible save. Cards stay about 260px; columns are computed only on load/resize with panel space reserved. Matching site suffixes are removed only from displayed titles: raw titles stay searchable and backed up. Pages have inset images or token-based placeholders; passages use softly clamped serif text; regions are full-bleed. Two saves have one rotated full-size back card; three or more have two. Stacks fan on hover; reduced motion disables hover transformations.

Filter by a named browser group, save type, or both. Ungrouped saves appear under All, without a pseudo-collection. A **Previously archived** filter appears when records archived by an older version are present; upgrading does not erase them. Search spans the current visible filter and matches title, site, URL, note, interpretation and saved passage text. Notes and model/user interpretations remain saved and searchable, but are not displayed or editable in this structural-design round.

Select a card to see its saves newest first in a full-height 400px panel. The grid and header translate together without changing card geometry. Switching pages crossfades content; close or Esc reverses the arrival. Below 748px a physically separate 400px panel cannot fit beside one card, so it follows the unchanged grid inline. Panel images preserve original ratios and passages are complete. Imageless page saves are omitted from mixed threads; a sole imageless page has a placeholder. The title appears only in the panel header. Each save opens its original spot:

- A passage uses Chrome's native `#:~:text=` highlight.
- A region saved with an anchor scrolls to the matching element and briefly outlines it. Legacy regions without anchors, changed pages and restricted pages simply open at the top.
- A whole-page save opens at the top.

## Delete and undo

There is no per-save delete. The single header delete, or Delete/Backspace while a card is selected, removes the whole page, including underlying legacy archived saves at that URL. Each deletion has its own **Deleted · Undo** toast for five seconds; hover pauses its timer. Cmd+Z (Ctrl+Z elsewhere) restores the most recent pending deletion. After expiry, metadata and local images/fragments are purged. The next card becomes selected, so repeated Delete presses work.

Pending save-level deletion jobs written by the previous version still undo and expire safely; those legacy jobs do not silently remove older archived records at the same URL. Failed cleanup keeps its deletion intent so the next launch can retry. If the hub displays **Retry deletion cleanup**, use it before continuing. A downloaded backup made before deletion still contains the old data.

## Back up and privacy

Use **More → Export** to download a `.tabhub` archive containing saved URLs and groups, notes and guesses, archive state, fragments and image bytes. Treat it as private browsing data: the file is not encrypted. **More → Import** restores a compatible backup and rejects conflicting local edits rather than overwriting them. Wait until any undo window or pending cleanup finishes before exporting or importing.

Chrome's own profile/extension removal can erase local data; keep a private backup elsewhere. The in-memory backup limit is 500 MB. Page-owned preview images are cached locally without cookies or referrer and are never loaded remotely by the hub. On-device model guesses are optional and generated only if Chrome reports an existing local model; without it, saving and searching still work. `file://` pages may require Chrome's **Allow access to file URLs** setting for marking.
