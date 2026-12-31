# Per-book workspace views and two-pill active book card

## Goal

Each book in a classroom owns its own full split-pane workspace view (left note tabs, active note, right reader tabs, split width/mode), and the active book card in `Books` displays a two-pill split footer strip (`[Note]` on the left, `[Save view]` on the right) so clicking a book swaps both panes to that book's study context.

## Requirements

1. **Per-book saved layouts (`room.bookLayouts[bookKey]`)**:
   - Each classroom stores `activeBookKey: string | null` and `bookLayouts: Record<string, { savedLayout?: LayoutSnapshot, manualLayout?: LayoutSnapshot, normalLayout?: LayoutSnapshot, pinnedNote?: string }>`.
   - Clicking a book in `Books` snapshots the outgoing book (or classroom) layout, sets `room.activeBookKey = book.key`, and applies that book's layout (replacing the left and right tab sets with that book's tabs, including its `split`, `full`, or freeform `normal` pane tree mode).
   - While `room.activeBookKey` is set, workspace layout changes auto-save into both `room.bookLayouts[activeBookKey]` (`savedLayout` and `normalLayout`) and `room.savedLayout`, while always resolving the book's live reading position (`resumeUrl`, `scrollState`, `pdfStates[file]`).
2. **First-open note & reader seeding for a book**:
   - When a book is clicked and has no prior `savedLayout`, its initial view opens:
     - **Right pane**: the book itself at its live reading location (`resumeUrl`/`scrollState` for web, `pdfStates[pdf]` for PDF).
     - **Left pane**: `bookLayout.pinnedNote` if valid; otherwise the most recent or sole chapter note in `book.files` (e.g. `zipline_streaming_feature_notes.md`), or `index.md` in `book.folder`, or topics linked to `book.key` in `room.topicLinks`.
3. **Variant B two-pill split strip on the active book card**:
   - The active book card in `Books` sets `aria-current="true"` and renders a compact `.sh-book-pair-strip` footer row beneath the main book row:
     - Left pill (`.sh-book-note-pill`): shows the active/paired note basename (or `Pin note…` if none) with a `file-text` icon. Clicking opens a `FuzzySuggestModal` to pick/pin a note (or create a new book note) and opens it in the left pane.
     - Right pill (`.sh-book-save-pill`): `Save view` button with the `save` icon (matching the top toolbar save icon, never a pushpin) that checkpoints the current view (`split`, `full`, or `normal` tree), left note(s), and exact right reader location (`url`, `scrollState`, `videoTime`, or PDF `page` and `zoom`) into `room.bookLayouts[book.key].manualLayout` and `pinnedNote`.
   - The book's `⋯` menu includes `Save book view`, `Restore saved book view` (when `manualLayout` exists, jumping back to the exact checkpointed note + URL/page), and `Pin note to book…`.
4. **Distinct book keys for same-domain web articles**:
   - `sourceInfo(value)` preserves the normalized URL pathname (`url.origin + pathname`) for non-publisher websites so multiple articles on the same domain (such as two blog posts on `www.zipline.ai`) have distinct `book.key` values and coexist in `Books`.
   - `BookNotes.folder(source, room)` and classroom book maps (`chapterDirs`, `webOutlines`, `chapterNotes`, `supplements`, `topicLinks`, `bookLayouts`) fall back to the legacy origin key (`web:https://<host>/`) when a single book from that origin exists in the classroom so existing linked folders continue working without migration loss.
5. **Material transfer and Sync merge**:
   - Moving or copying a book between classrooms in `editMaterial` transfers its `bookLayouts[srcKey]` entry with full undo support.
   - `mergeClassroom` in `store.js` merges `bookLayouts` per book key using `updatedAt` timestamps on `savedLayout` and `manualLayout`, matching classroom-level layout sync.

## Data shape

```js
room.activeBookKey = 'web:https://www.zipline.ai/blog/approaches-to-streaming-features'; // or null
room.bookLayouts = {
  [bookKey]: {
    pinnedNote: '📚 Book Notes/Approaches To Streaming Features/zipline_streaming_feature_notes.md',
    savedLayout: { mode: 'split', leftWidth: 50, leftFiles: [...], activeLeftFile: '...', rightItems: [...], activeRightIndex: 0, activeSide: 'left', updatedAt: 1735600000000 },
    manualLayout: { mode: 'split', leftWidth: 50, leftFiles: [...], activeLeftFile: '...', rightItems: [...], activeRightIndex: 0, activeSide: 'left', updatedAt: 1735600000000 },
  },
};
```

## Out of scope

- Separate paper surface or daily study timer per book (those remain classroom-scoped).
- Per-course two-pill strip (courses already manage per-lecture notes in their outline).

## Files

- `src/lib/book-notes.js`: Preserve pathname in `sourceInfo` for generic web pages and add legacy origin-key fallback in `BookNotes.folder`.
- `src/lib/store.js`: Normalize `activeBookKey` and `bookLayouts` on classrooms and merge `bookLayouts` timestamps in `mergeClassroom`.
- `src/lib/layout.js`: Add `activateBook(room, book, options)`, `saveBookLayout(room, bookKey)`, `restoreBookLayout(room, bookKey)`, and sync active book layout during `snapshot()` / `saveLayout()`.
- `src/lib/explorer.js`: Wire book row click to `layout.activateBook`, render Variant B `.sh-book-pair-strip` on the active book card, and add book view actions to the `⋯` menu.
- `src/lib/materials.js`: Transfer `bookLayouts[srcKey]` on book move/copy with undo.
- `styles.css`: Style `.sh-library-book[aria-current="true"]` and `.sh-book-pair-strip` pills for light/dark themes and narrow sidebars.
- `test/`: Unit and DOM tests for per-book view activation, manual checkpoint/restore, Variant B strip controls, same-domain web books, and Sync/transfer behavior.
