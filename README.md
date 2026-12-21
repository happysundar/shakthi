# Shakthi

Shakthi is a desktop-only Obsidian plugin that turns your vault into a side-by-side study workspace built around **Classrooms**.

## Features

- **Classrooms & Cover Art:** Group books, courses, websites, PDFs, Markdown notes, folders, and canvases by topic. Each classroom gets a tinted icon tile or a pasted book cover (`Right-click -> Paste cover image`), plus rename and archive support.
- **Side-by-Side Split Reader:** Opening a classroom places your study notes on the left and your reading or video source (Manning, O'Reilly, Coursera, YouTube, or local PDFs) on the right.
- **Structured Book & Course Notes:** Create a dedicated notes folder with an `Index.md` and date-stamped chapter or video notes from the classroom sidebar.
- **Built-in Study Browser:** Persistent login session (`persist:shakthi-learning`), 1Password CLI (`op`) and macOS Keychain auto-login, interactive `Teach Login` picker, OAuth pop-up window handling, Find in page (`Cmd+F`), zoom (`Cmd+=` / `Cmd+-` / `Cmd+0`), and per-tab Light/Dark theme override.
- **Reading & Video Memory:** Remembers inner-container scroll positions, DOM text anchors, high-water mark (`Jump to furthest position`), video timestamps, one-click `Stamp Video` frame capture, and PDF page/zoom state across Obsidian Sync.
- **Media & Image Tools:** Right-click any figure in the reader to **Copy image** (even under lightbox/zoom overlays), right-click `<video>` or `.mp4` links to download and embed offline into `media/`, and drag the bottom-right handle on images in Reading view to resize them in Markdown.
- **Speechify Read-Aloud (macOS):** Read selected text from the reader toolbar, floating selection button, or right-click menu, or `Option+click` any paragraph in web views, Markdown reading views, and PDFs.
- **Paper Surfaces & Study Tracker:** Nine Paperman-inspired surface presets (`classic-matte`, `sunbaked-parchment`, `engineering-grid`, `dotted-grid`, etc.) with an optional reader grain overlay, plus an idle-aware study timer and activity calendar that syncs to `daily/YYYY-MM-DD.md`.

## Installation

Clone this repository and run the installer against your Obsidian vault:

```sh
git clone https://github.com/happysundar/shakthi.git
cd shakthi
./scripts/install.sh /path/to/your/obsidian/vault
```

The installer:
1. Builds `dist/main.js` and copies `manifest.json`, `styles.css`, `main.js`, and the `shakthi` theme into `<vault>/.obsidian/`.
2. Enables `shakthi` in `<vault>/.obsidian/community-plugins.json` without overwriting your existing `data.json`.
3. Installs optional companion plugins (`pdf-plus`, `lumen-pdf-annotator` when available) and checks for `1password-cli` and `Speechify.app`.

## Development

```sh
npm run build
npm test
OBSIDIAN_VAULT=/path/to/your/obsidian/vault npm run deploy
```
