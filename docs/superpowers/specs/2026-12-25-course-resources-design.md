# Course resources (links, textbooks, classroom materials)

## Goal

Learners attach durable resources to an imported course (program page, GitHub, textbook PDF, O’Reilly reader) without hiding them in `Index.md` alone or duplicating files already on the classroom.

## Requirements

1. **Course-level resources** stored on `site.course.resources` (existing field), including web URLs, copied vault files, and **references** to existing classroom PDFs or websites (`ref` = `sourceInfo` key).
2. **Visible in the outline** when a course is expanded: a **Resources** section above the lecture list, with open actions and **Add resource**.
3. **Course ⋮ menu** includes **Add resource…** (same dialog as the outline).
4. **Index.md mirror**: optional `## Resources` block between playlist link and `## Lectures`, maintained inside `<!-- shakthi-resources -->` markers (refresh never touches it except Shakthi updates on add/link).
5. Per-lecture materials unchanged (disclosure on each lecture).

## Resource shape

```js
{ kind: 'Reading' | 'Slides' | 'Homework' | 'Notes', name: string, url?: string, path?: string, ref?: string, done?: boolean }
```

Identity for homework completion: `path || ref || url`.

## Out of scope

- Drag-and-drop supplements parity with books.
- Resource counts on collapsed course rows.
- Deleting resources from UI (later).

## Files

- `src/lib/course.js` — link ref, index sync, `findSource`, `openResource`.
- `src/lib/lecture-materials.js` — link picker, `courseResources`, homework key fix.
- `src/lib/outline.js` — inline Resources section.
- `src/lib/explorer.js` — menu item.
- `test/course.test.js` — link ref, index sync, refresh preservation.
- `styles.css` — Resources block spacing if needed.