# Shakthi Obsidian Plugin Handoff

## Context

`Shakthi` is a desktop-only Obsidian plugin that turns the left File Explorer and main editor area into a study environment built around **Classrooms**. It combines four separate workflows (`focus-modes`, core `Workspaces`, `web-view`, and `webviewer-bookmarks`) into one unified study environment:

1. Selecting a **Classroom** on the left opens a side-by-side vertical split in the center `main` workspace area with Markdown notes and Canvases on the left half and reading or video sources on the right half.
2. Reading sources on the right half include both embedded websites (`manning.com`, `livebook.manning.com`, `learning.oreilly.com`, `coursera.org`, `youtube.com`) running inside a persistent Electron session partition (`persist:shakthi-learning`) and local `.pdf` books from the vault.
3. Website logins are automated per domain through sequential 1Password CLI (`op`) pre-fetching on classroom entry, with fallback to Obsidian's native Keychain (`app.secretStorage` / `SecretComponent`) and vault-synced credentials, plus an interactive `Teach Login` element picker for custom sites.
4. Reading progress is remembered across sessions and across Macs via Obsidian Sync: inner-container scroll ratios and DOM text anchors for web books, a `Jump to furthest position` high-water mark button if the user scrolls upward before closing, HTML5 `<video>.currentTime` timestamps with YouTube `?t=` URL rewriting, one-click `Stamp Video` frame and timestamp capture to the active note, and local PDF page and zoom synchronization with `lumen-pdf-annotator` and native PDF views.
5. Each classroom also configures a Paperman-inspired paper surface preset (`classic-matte`, `sunbaked-parchment`, `engineering-grid`, `dotted-grid`, `whisper-weave`, `painters-press`, `vellum-mist`, `carbon-ledger`, `monastic-felt`) with a visual swatch dropdown and an optional click-through matte grain overlay over the right-hand reader pane, plus a silent idle-aware study timer and daily goal that syncs to `daily/YYYY-MM-DD.md` under `## Shakthi Study Log`.

## Relevant files

- `package.json`: Defines `npm run build`, `npm test`, and `npm run deploy`.
- `scripts/build.js`: Bundles `src/main.js` and `src/lib/*.js` into `dist/main.js`.
- `scripts/deploy.js`: Copies `manifest.json`, `styles.css`, and `dist/main.js` as `main.js` into `<vault>/.obsidian/plugins/shakthi/`, installs the `shakthi` theme into `<vault>/.obsidian/themes/shakthi/`, seeds `data.json` from `focus-modes` only if `data.json` does not already exist, and enables `shakthi` in `.obsidian/community-plugins.json`.
- `scripts/install.sh`: Installs Shakthi and its optional companion plugins (`lumen-pdf-annotator`) into an Obsidian vault.
- `src/main.js`: Plugin entry point, lifecycle hooks, ribbon icon, and study commands.
- `src/lib/store.js`: Classroom normalization, default site login templates, study stats CRDT-style merge, and `PathFilter`.
- `src/lib/explorer.js`: Classroom panel, book-notes index/chapter hierarchy, cover paste, rename/archive, and activity calendar.
- `src/lib/layout.js`: Split-pane management, right-hand reader routing, and saved layout restoration.
- `src/lib/webview.js` & `src/lib/browser-extras.js`: Embedded `<webview>` reader, 1Password/Keychain auto-login, Find in page (`Cmd+F`), zoom, per-tab theme override, and OAuth pop-up window handling.
- `src/lib/memory.js`: Scroll/anchor/video/PDF position memory and video frame stamping.
- `src/lib/speechify.js`: macOS Speechify integration (toolbar button, selection popover, right-click menu, and `Option+click` paragraph reading).
- `src/lib/image-copy.js`, `src/lib/video-import.js`, `src/lib/image-resize.js`: Right-click image copy, local video download/embed into `media/`, and Reading-view image corner resize.
- `src/lib/paper.js` & `src/lib/tracker.js`: Paper surface themes and idle-aware study timer.

## Commands

```sh
# Build dist/main.js
npm run build

# Run the test suite
npm test

# Deploy into an Obsidian vault (defaults to ~/obsidian_vault or $OBSIDIAN_VAULT)
OBSIDIAN_VAULT=/path/to/vault npm run deploy
```

- Never overwrite an existing `<vault>/.obsidian/plugins/shakthi/data.json` during `npm run deploy`; live classroom layouts, reading positions, and study stats live in that file.
