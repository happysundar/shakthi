# AGENTS.md

Read `HANDOFF.md` in this repository before making changes.

## UI requirements for all Shakthi work

Apply these standards through Obsidian and Shakthi components, not a second app shell.

1. Read and apply the project-local [frontend-design](src/skills/frontend-design/SKILL.md)
   before design or implementation. For HTML, CSS, or client JavaScript start
   with [modern-web-guidance](src/skills/modern-web-guidance/SKILL.md), retrieve
   the relevant guides and check compatibility and fallbacks for Obsidian's
   Electron version. If guidance is unavailable, flag it before UI work.
2. Before creating or changing a layout or component, present structurally
   distinct visual options. Use the local [prototype](src/skills/prototype/SKILL.md)
   workflow for switchable variants or clear visual alternatives.
   Wait for the user's explicit choice. Implement
   only the chosen design and remove prototype controls before shipping.
3. Reuse shared theme tokens, typography, and components. Use Space Grotesk
   for display, Plus Jakarta Sans for UI, and JetBrains Mono for code and logs.
   Preserve user-selected note fonts and paper settings. Use Lucide icons,
   visible labels, and consistent alignment, size, padding, and radii per group.
   On book rows, place a 16px Lucide `book-open` icon inside the Details
   button, 6px before the visible label. Center both vertically and hide the
   decorative icon from screen readers.
   Give buttons visible 1px borders, including primary actions. Give familiar
   icon-only controls accessible names and tooltips. No emoji in UI chrome.
4. Keep controls compact. Test long labels, narrow sidebars, split panes,
   light and dark themes, keyboard focus, and relevant empty/error states.
   Hover must not rebuild panels or shift content. Preserve scroll and focus.
5. Before calling UI work complete, inspect the changed states in the rendered
   interface against the standards and run relevant tests. A passing Node
   suite alone is not a visual check. State what could not be verified.

Keep `src/skills/` out of the Obsidian runtime bundle.

## Quick reference

- **Build**: `npm run build` (`node scripts/build.js` bundles `src/main.js` and `src/lib/*.js` into `dist/main.js`)
- **Test**: `npm test` (`node --test test/*.test.js`)
- **Deploy**: `OBSIDIAN_VAULT=/path/to/vault npm run deploy` (`node scripts/build.js && node scripts/deploy.js`, preserves existing `data.json` in the vault)
