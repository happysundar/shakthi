const fonts = ['Charter', 'Palatino', 'Iowan Old Style', 'Georgia', 'Baskerville', 'Avenir Next',
  'Gill Sans', 'Menlo', 'Noteworthy', 'Bradley Hand', 'Chalkboard SE', 'Cochin'];
const FONT_EXT = /\.(ttf|otf|woff2?)$/i;
const FONT_FORMAT = { ttf: 'truetype', otf: 'opentype', woff: 'woff', woff2: 'woff2' };

function parseVaultFont(filePath) {
  const parts = String(filePath || '').split('/');
  if (parts[0] !== 'fonts' || parts.length < 2 || parts.length > 3) return null;
  const filename = parts.at(-1);
  const extMatch = filename.match(FONT_EXT);
  if (!extMatch) return null;
  const ext = extMatch[1].toLowerCase();
  const base = filename.slice(0, -extMatch[0].length);

  const consola = base.match(/^consola([biz])?(?:-powerline)?$/i);
  if (consola) {
    const mod = (consola[1] || '').toLowerCase();
    return {
      family: /powerline/i.test(base) ? 'Consolas Powerline' : 'Consolas',
      weight: mod === 'b' || mod === 'z' ? '700' : '400',
      style: mod === 'i' || mod === 'z' ? 'italic' : 'normal',
      format: FONT_FORMAT[ext],
      path: filePath,
    };
  }

  const variable = base.includes('[');
  const cleaned = base.replace(/\[[^\]]*\]/g, '').replace(/-\d+(?:\.\d+)+$/g, '');
  let weight = variable ? '100 900' : '400';
  let style = 'normal';
  const styleMatch = cleaned.match(/[-_ ]?(BoldItalic|Bold|Italic|Regular|Medium|Light|SemiBold|ExtraBold)$/i);
  let rawFamily = cleaned;
  if (styleMatch) {
    rawFamily = cleaned.slice(0, -styleMatch[0].length);
    const token = styleMatch[1].toLowerCase();
    if (token === 'bolditalic') { weight = '700'; style = 'italic'; }
    else if (token === 'bold') weight = '700';
    else if (token === 'italic') style = 'italic';
    else if (token === 'light') weight = '300';
    else if (token === 'medium') weight = '500';
    else if (token === 'semibold') weight = '600';
    else if (token === 'extrabold') weight = '800';
  }

  const family = (rawFamily || (parts.length === 3 ? parts[1] : base))
    .replace(/NerdFont/g, ' Nerd Font')
    .replace(/FontMono/g, 'Font Mono')
    .replace(/RecMono/g, 'Rec Mono ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!family) return null;
  return { family, weight, style, format: FONT_FORMAT[ext], path: filePath };
}
const PAPER_INK = '#1f1e1b';
const DARK_INK = '#e4e2dd';
const SOFTEN_READER = 'Soften websites and PDFs';

function svgPattern(width, height, content) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const grain = svgPattern(128, 128, `
  <filter id="grain" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="3" stitchTiles="stitch"/>
    <feColorMatrix type="saturate" values="0"/>
  </filter>
  <rect width="100%" height="100%" filter="url(#grain)"/>
`);
const weave = svgPattern(6, 6, '<path d="M1 0v6M4 0v6M0 2h6M0 5h6" stroke="#735b3e" stroke-opacity=".11"/>');
const dots = svgPattern(16, 16, '<circle cx="8" cy="8" r="1" fill="#76634e" fill-opacity=".42"/>');
const grid = svgPattern(80, 80, `
  <path d="M16 0v80M32 0v80M48 0v80M64 0v80M0 16h80M0 32h80M0 48h80M0 64h80"
    fill="none" stroke="#4c7863" stroke-opacity=".19"/>
  <path d="M0 0H80M0 0V80" fill="none" stroke="#4c7863" stroke-opacity=".42" stroke-width="2"/>
`);
const ledger = svgPattern(32, 20, '<path d="M0 19.5h32" stroke="#adb8c5" stroke-opacity=".23"/>');

// Tileable, local textures. Use fixed seeds so previews and the full sheet match.
function tooth(frequency, opacity, seed) {
  return svgPattern(192, 192, `<filter id="p" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency="${frequency}" seed="${seed}" numOctaves="4" stitchTiles="stitch"/>
    <feColorMatrix type="saturate" values="0"/>
    <feComponentTransfer><feFuncR type="linear" slope="2" intercept="-.5"/><feFuncG type="linear" slope="2" intercept="-.5"/><feFuncB type="linear" slope="2" intercept="-.5"/></feComponentTransfer>
    </filter><rect width="100%" height="100%" opacity="${opacity}" filter="url(#p)"/>`);
}
function fibers(color, length, count) {
  let seed = count;
  const random = n => Math.floor(((seed = seed * 16807 % 2147483647) / 2147483647) * n);
  let paths = '';
  for (let i = 0; i < count; i++) {
    const x = random(240), y = random(240);
    const dx = random(length) + 2, dy = random(length * 2) - length;
    paths += `M${x} ${y}q${random(length)} ${random(length)-length/2} ${dx} ${dy}`;
  }
  return svgPattern(240, 240, `<path d="${paths}" fill="none" stroke="${color}" stroke-width=".8" stroke-opacity=".15"/>`);
}
function ruling(w, h, d, color) {
  return svgPattern(w, h, `<path d="${d}" fill="none" stroke="${color}" stroke-opacity=".2" stroke-width=".8"/>`);
}
function sheet(label, bg, pattern, grainOpacity, fg = PAPER_INK) {
  return { label, bg, pattern, grainOpacity, size: 'auto', fg };
}

function dotBook(label, bg, color, spacing, radius = 1.15, fg = PAPER_INK) {
  const mid = spacing / 2;
  return sheet(label, bg, svgPattern(spacing, spacing,
    `<circle cx="${mid}" cy="${mid}" r="${radius}" fill="${color}" fill-opacity=".7"/>`), .04, fg);
}

function ruledBook(label, bg, color, spacing, margin = false) {
  const lines = ruling(12, spacing, 'M0 .5h12', color);
  // The margin spans the sheet once, independently of the repeating rules.
  const edge = 'linear-gradient(to right, transparent 25px, #ca526470 25px 26px, transparent 26px 29px, #ca526445 29px 30px, transparent 30px)';
  return sheet(label, bg, margin ? edge + ', ' + lines : lines, .045);
}

const NOTEBOOKS = {
  'blue-dots': dotBook('Sky Blue Dots', '#a4c8eb', '#ffffff', 19, 1.35),
  'legal-yellow': ruledBook('Legal Yellow', '#ffef99', '#2c6f9a', 26, true),
  'composition': ruledBook('Composition Book', '#fffefd', '#3174c2', 27, true),
  'powder-dots': dotBook('Powder Blue Dots', '#c7def7', '#ffffff', 15),
  'legal-lemon': ruledBook('Lemon Legal Pad', '#fff7c1', '#53789e', 22, true),
  'wide-rule': ruledBook('Wide Ruled', '#edf6ff', '#2c5c99', 34, true),
  'mint-dots': dotBook('Mint Dots', '#c0e7dc', '#ffffff', 18, 1.4),
  'lavender-dots': dotBook('Lavender Dots', '#d0c6ea', '#ffffff', 19, 1.3),
  'bullet-journal': dotBook('Bullet Journal', '#fafbfd', '#8a9ab3', 20, .95),
  'french-rule': sheet('French Ruled', '#fbf9ff', ruling(32, 32,
    'M0 .5h32M0 8h32M0 16h32M0 24h32M.5 0v32', '#7661be'), .035),
  'fine-graph': sheet('Fine Graph', '#f1f9fa', ruling(12, 12, 'M0 .5h12M.5 0v12', '#418b96'), .035),
  'cross-grid': sheet('Cross Grid', '#f2f5fa', ruling(21, 21, 'M8 10.5h5M10.5 8v5', '#335e94'), .035),
  'pink-rule': ruledBook('Rose Notebook', '#ffeff4', '#a75880', 25),
  'green-rule': ruledBook('Green Ledger', '#e3f1e6', '#367f61', 22, true),
  'narrow-rule': ruledBook('Narrow Ruled', '#f3f5f8', '#436380', 19),
  'college-blue': sheet('College Blue', '#f6faff', ruling(16, 26, 'M0 25.5h16', '#447bc0'), .04),
  'engineering-grid': { label: 'Engineering Grid', bg: '#edf1df', fg: PAPER_INK, pattern: grid, size: '80px 80px', grainOpacity: 0.08 },
  'dotted-grid': { label: 'Dotted Grid', bg: '#faf2e4', fg: PAPER_INK, pattern: dots, size: '16px 16px', grainOpacity: 0.08 },
  'isometric': sheet('Isometric', '#e6eff5', ruling(32, 18.48, 'M0 0L32 18.48M0 18.48L32 0M.5 0v19M16 0v19', '#607f9b'), .04),
};

const LIGHT_PAPERS = {
  none: { label: 'None', bg: 'var(--background-primary)', fg: 'var(--text-normal)', pattern: 'none', size: 'auto', grainOpacity: 0 },
  'snow-cotton': sheet('Snow Cotton', '#fcfcff', tooth('.32', .13, 2), .06),
  'blue-laid': sheet('Blue Laid', '#dbeafb', ruling(42, 4, 'M0 1h42M1 0v4', '#6381a5'), .07),
  'rose-kozo': sheet('Rose Kozo', '#fbe3ec', fibers('#a65b81', 24, 145), .07),
  'sage-press': sheet('Sage Cold Press', '#dceadd', tooth('.13', .21, 5), .09),
  'lilac-linen': sheet('Lilac Linen', '#e9e3fa', ruling(7, 7, 'M1 0v7M4 0v7M0 2h7M0 5h7', '#8e82b5'), .06),
  'ice-vellum': sheet('Ice Vellum', '#e1f5f8', tooth('.015 .07', .11, 9), .04),
  'silver-fleck': sheet('Silver Fleck', '#e6e9ef', fibers('#53566c', 4, 380), .11),
  'sea-glass': sheet('Sea Glass', '#cbebe5', tooth('.03', .14, 4), .08),
  'peach-rag': sheet('Peach Rag', '#ffe3d6', fibers('#be653c', 10, 230), .12),
  'cloud-press': sheet('Cloud Hot Press', '#edf3fc', tooth('.55', .08, 7), .03),
  'orchid-rough': sheet('Orchid Rough', '#ead4eb', tooth('.19', .24, 3), .13),
  'reed-paper': sheet('Reed Paper', '#e8edce', fibers('#637439', 34, 116), .09),
  'classic-matte': { label: 'Classic Matte', bg: '#f7f0e2', fg: PAPER_INK, pattern: 'none', size: 'auto', grainOpacity: 0.12 },
  'sunbaked-parchment': { label: 'Sunbaked Parchment', bg: '#efdbb0', fg: PAPER_INK, pattern: 'none', size: 'auto', grainOpacity: 0.19 },
  'whisper-weave': { label: 'Whisper Weave', bg: '#f4ead9', fg: PAPER_INK, pattern: weave, size: '6px 6px', grainOpacity: 0.10 },
  'painters-press': { label: "Painter's Press", bg: '#f8f1df', fg: PAPER_INK, pattern: 'none', size: 'auto', grainOpacity: 0.25 },
  'vellum-mist': { label: 'Vellum Mist', bg: '#f1ede4', fg: PAPER_INK, pattern: 'none', size: 'auto', grainOpacity: 0.06 },
  sunlight: { label: 'Sunlight yellow', bg: '#fff9d9', fg: PAPER_INK, pattern: 'none', size: 'auto', grainOpacity: 0.04 },
  mint: { label: 'Light mint', bg: '#e5f9ef', fg: PAPER_INK, pattern: 'none', size: 'auto', grainOpacity: 0.04 },
  doodles: { label: 'Doodles', bg: '#f5f2eb', fg: PAPER_INK, pattern: 'var(--sh-doodles, none)', size: '464px auto', grainOpacity: 0.01 },
};

const DARK_PAPERS = {
  'blueprint-dots': dotBook('Blueprint Dots', '#214574', '#b7daff', 20, 1.1, '#f4f8ff'),
  'midnight-grid': sheet('Midnight Grid', '#142844', ruling(22, 22, 'M0 .5h22M.5 0v22', '#93bcfc'), .06, '#e0efff'),
  'forest-felt': sheet('Forest Felt', '#163832', tooth('.38', .16, 6), .12, '#e1f5ea'),
  'plum-silk': sheet('Plum Silk', '#39263d', tooth('.04 .48', .17, 8), .07, '#f9eafa'),
  'slate-fiber': sheet('Slate Fiber', '#303b49', fibers('#dee6f7', 18, 175), .09, '#f3f7ff'),
  'carbon-ledger': { label: 'Carbon Ledger', bg: '#1d2024', fg: DARK_INK, pattern: ledger, size: '32px 20px', grainOpacity: 0.12 },
  'monastic-felt': { label: 'Monastic Felt', bg: '#221f26', fg: DARK_INK, pattern: 'none', size: 'auto', grainOpacity: 0.23 },
};

const PAPER_PRESETS = { none: LIGHT_PAPERS.none, ...NOTEBOOKS, ...LIGHT_PAPERS, ...DARK_PAPERS };
const darkSelector = Object.keys(DARK_PAPERS).map(id => '[data-shakthi-paper="' + id + '"]').join(',');
const darkLink = '#ffe277';
const darkExternalIcon = svgPattern(16, 16,
  `<path d="M7 3H2v11h11V9M9 2h5v5M14 2L7 9" fill="none" stroke="${darkLink}" stroke-width="1.6" stroke-linejoin="round"/>`);

const paperVariables = {
  '--shakthi-paper-bg': 'bg',
  '--shakthi-paper-fg': 'fg',
  '--shakthi-paper-pattern': 'pattern',
  '--shakthi-paper-size': 'size',
  '--shakthi-grain-opacity': 'grainOpacity',
};

const styles = `
.shakthi-paper-selector,
.shakthi-paper-option,
.shakthi-paper-overlay-toggle {
  display: flex;
  align-items: center;
  gap: 0.5em;
}
.shakthi-paper-selector,
.shakthi-paper-option {
  min-width: 0;
  height: auto;
  white-space: normal;
  text-align: left;
}
.shakthi-paper-popover {
  position: fixed;
  inset: auto;
  box-sizing: border-box;
  width: min(768px, calc(100vw - 16px));
  margin: 0;
  overflow: auto;
  padding: 14px;
  color: var(--text-normal);
  background: var(--background-primary);
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-m);
  box-shadow: var(--shadow-s);
}
.shakthi-paper-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(218px, 100%), 1fr));
  gap: 8px;
  margin-bottom: 8px;
}

.shakthi-paper-options > h3 {
  grid-column: 1 / -1;
  margin: 10px 0 2px;
  padding: 10px 0 0;
  border-top: 1px solid var(--background-modifier-border);
  font: 700 16px/1.4 "Space Grotesk",var(--font-interface);
  color: var(--text-normal);
}
.shakthi-paper-options > h3:first-child { margin: 0; padding: 0; border: 0; }
.shakthi-paper-options > h3.sh-dark-section {
  background: #202e41; color: #edf5ff; padding: 8px 12px; border-radius: 6px;
}
.shakthi-paper-popover::before {
  content: "Classroom paper";
  display: block;
  font: 700 18px "Space Grotesk", var(--font-interface);
  margin-bottom: 12px;
}
body .shakthi-paper-popover button.shakthi-paper-option {
  position: relative;
  display: block;
  width: 100%;
  height: auto;
  padding: 0;
  overflow: hidden;
  border-radius: 9px;
  border: 1px solid var(--sh-edge, var(--background-modifier-border-hover));
  box-shadow: none;
  text-align: left;
  cursor: pointer;
}
body .shakthi-paper-popover button.shakthi-paper-option:is(:hover,[aria-pressed=true],:focus-visible) {
  outline: 2px solid var(--sh-accent, var(--interactive-accent));
  outline-offset: 0;
}
.shakthi-paper-option[aria-pressed=true]::after {
  content: "✓";
  position: absolute;
  top: 10px;
  right: 10px;
  background: var(--sh-accent, var(--interactive-accent));
  color: var(--sh-on, var(--text-on-accent));
  border-radius: 50%;
  width: 19px;
  font: 700 13px/19px var(--font-interface);
  text-align: center;
}
.shakthi-paper-popover .shakthi-paper-option .shakthi-paper-swatch {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 115px;
  padding: 12px 14px;
  border: 0;
  display: grid;
  grid-template-columns: minmax(0,1fr);
  align-content: center;
  justify-items: start;
  gap: 4px;
  white-space: normal;
  overflow-wrap: normal;
}
.shakthi-paper-swatch > span { position: relative; z-index: 1; color: inherit; }
.shakthi-paper-swatch .sh-paper-title { padding-right: 18px; font: 700 16px/1.2 "Space Grotesk",var(--font-interface); }
.shakthi-paper-swatch .sh-paper-prose { font: 18px/1.35 Palatino,Georgia,serif; }
.shakthi-paper-swatch .sh-paper-ui { font: 500 13px/1.35 "Plus Jakarta Sans",system-ui; }
.shakthi-paper-swatch .sh-paper-code { font: 400 12px/1.4 "JetBrains Mono",monospace; }
.shakthi-paper-overlay-toggle {
  padding: 12px 0 0;
  border-top: 1px solid var(--background-modifier-border);
  font: 500 13px var(--font-interface);
}
.shakthi-paper-selector { width: 100%; }
.shakthi-paper-selector::after { content: '⌄'; margin-left: auto; }
.shakthi-paper-swatch {
  position: relative;
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 2em;
  height: 1.4em;
  border: 1px solid var(--background-modifier-border);
  border-radius: 3px;
}
.shakthi-paper-swatch,
body[data-shakthi-paper]:not([data-shakthi-paper="none"]) .mod-root
  :is(.markdown-preview-view, .markdown-source-view, .canvas) {
  color: var(--shakthi-paper-fg);
  background-color: var(--shakthi-paper-bg);
  background-image: var(--shakthi-paper-pattern);
  background-size: var(--shakthi-paper-size);
}
/* Keep the base rule at the same specificity as the dark paper overrides. */
body[data-shakthi-paper]:where(:not([data-shakthi-paper="none"])) .mod-root
  :is([data-type="markdown"], [data-type="canvas"]) > .view-content {
  position: relative;
  isolation: isolate;
  --background-primary: var(--shakthi-paper-bg);
  --canvas-background: var(--shakthi-paper-bg);
  --text-normal: var(--shakthi-paper-fg);
  --text-muted: color-mix(in srgb, var(--shakthi-paper-fg) 75%, var(--shakthi-paper-bg));
  --text-faint: var(--text-muted);
  --inline-title-color: var(--text-normal);
  --h1-color: var(--text-normal);
  --h2-color: var(--text-normal);
  --h3-color: var(--text-normal);
  --h4-color: var(--text-normal);
  --h5-color: var(--text-normal);
  --h6-color: var(--text-normal);
  --bold-color: var(--text-normal);
  --italic-color: var(--text-normal);
  --blockquote-color: var(--text-normal);
  --list-marker-color: var(--text-muted);
  --text-accent: #17477d;
  --text-accent-hover: #123967;
  --link-color: var(--text-accent);
  --link-external-color: var(--text-accent);
  --link-color-hover: var(--text-accent-hover);
  --link-external-color-hover: var(--text-accent-hover);
  --code-normal: var(--text-normal);
  --code-background: color-mix(in srgb, var(--text-normal) 7%, var(--background-primary));
  --code-comment: var(--text-muted);
  --code-keyword: var(--text-accent);
  --code-function: var(--text-accent);
  --code-string: #115039;
  --code-value: #68296b;
  --code-property: var(--text-accent);
  --code-tag: var(--text-accent);
  --code-operator: var(--text-normal);
  --code-punctuation: var(--text-normal);
  --code-important: var(--code-value);
}
body:is(${darkSelector}) .mod-root :is([data-type="markdown"], [data-type="canvas"]) > .view-content {
  color-scheme: dark;
  --text-accent: #b7deff;
  --text-accent-hover: #eaf6ff;
  --link-color: ${darkLink};
  --link-color-hover: #fff5bd;
  --link-external-color: var(--link-color);
  --link-external-color-hover: var(--link-color-hover);
  --link-unresolved-color: var(--link-color);
  --link-unresolved-opacity: 1;
  --link-unresolved-decoration-style: dashed;
  --code-string: #b4f4d0;
  --code-value: #ffcef0;
  --text-highlight-bg: #765d1e;
  --text-selection: #385b80;
  --background-secondary: var(--code-background);
  --background-modifier-border: #61758a;
}
body:is(${darkSelector}) .mod-root :is(.markdown-preview-view, .markdown-source-view, .canvas)
  a.external-link {
  background-image: ${darkExternalIcon};
  background-repeat: no-repeat;
  background-position: right center;
  background-size: .85em;
  padding-inline-end: 1em;
}
body:is(${darkSelector}) .mod-root :is(.markdown-preview-view, .markdown-source-view, .canvas)
  :is(.image-embed img, img:not(.emoji):not(.icon)) {
  background-color: #fbfcfe;
  border-radius: 4px;
  box-shadow: 0 0 0 3px #fbfcfe;
  mix-blend-mode: normal;
  filter: none;
}
body:is(${darkSelector}) .mod-root .markdown-source-view .cm-content {
  caret-color: var(--shakthi-paper-fg);
}
.shakthi-paper-swatch::after,
body[data-shakthi-paper]:not([data-shakthi-paper="none"]) .mod-root
  :is([data-type="markdown"], [data-type="canvas"]) > .view-content::after,
body[data-shakthi-reader-overlay="on"] .mod-root
  [data-type="pdf"] > .view-content::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  background-image: ${grain};
  opacity: var(--shakthi-grain-opacity);
}
body[data-shakthi-reader-overlay="on"] .mod-root
  [data-type="pdf"] > .view-content {
  position: relative;
  isolation: isolate;
}
body[data-shakthi-reader-overlay="on"] .mod-root
  [data-type="pdf"] > .view-content::after {
  opacity: 0.12;
}
`;

function resolvePresetId(id) {
  return typeof id === 'string' && Object.hasOwn(PAPER_PRESETS, id) ? id : 'none';
}

function setPaperVariables(el, presetId) {
  for (const [name, field] of Object.entries(paperVariables)) {
    el.style.setProperty(name, String(PAPER_PRESETS[presetId][field]));
  }
}

class PaperManager {
  constructor(plugin) {
    this.plugin = plugin;
    this.styleElements = new Map();
    this.vaultFontSheets = new Map();
    plugin?.register?.(() => {
      for (const [doc, sheet] of this.styleElements) {
        sheet.remove();
        this.vaultFontSheets.get(doc)?.remove();
        const { body } = doc;
        if (!body) continue;
        delete body.dataset.shakthiPaper;
        delete body.dataset.shakthiFont;
        delete body.dataset.shakthiSize;
        body.style.removeProperty('--sh-note-font');
        body.style.removeProperty('--sh-note-size');
        delete body.dataset.shakthiReaderOverlay;
        for (const name of Object.keys(paperVariables)) body.style.removeProperty(name);
      }
      this.styleElements.clear();
      this.vaultFontSheets.clear();
    });
  }

  scanVaultFonts() {
    const files = this.plugin?.app?.vault?.getFiles?.() || [];
    const faces = [];
    for (const file of files) {
      const parsed = parseVaultFont(file.path);
      if (parsed) faces.push(parsed);
    }
    return faces;
  }

  ensureVaultFonts(doc) {
    const faces = this.scanVaultFonts();
    const families = [...new Set(faces.map(f => f.family))].sort((a, b) => a.localeCompare(b));
    if (!doc || !faces.length) return families;
    const adapter = this.plugin?.app?.vault?.adapter;
    if (typeof adapter?.getResourcePath !== 'function') return families;
    const css = faces.map(face => {
      const url = adapter.getResourcePath(face.path);
      return `@font-face{font-family:${JSON.stringify(face.family)};src:url(${JSON.stringify(url)}) format("${face.format}");font-weight:${face.weight};font-style:${face.style};font-display:swap;}`;
    }).join('\n');
    let sheet = this.vaultFontSheets.get(doc);
    if (!sheet) {
      sheet = doc.createElement('style');
      doc.head.append(sheet);
      this.vaultFontSheets.set(doc, sheet);
    }
    if (sheet.textContent !== css) sheet.textContent = css;
    return families;
  }

  getAvailableFonts(doc = globalThis.document) {
    const vaultFamilies = this.ensureVaultFonts(doc);
    return [...fonts, ...vaultFamilies.filter(name => !fonts.includes(name))];
  }

  installStyles(doc) {
    if (this.styleElements.has(doc)) return;
    const sheet = doc.createElement('style');
    sheet.textContent = styles;
    doc.head.append(sheet);
    this.styleElements.set(doc, sheet);
  }

  applyClassroomSurface(classroomOrNull) {
    const body = globalThis.document?.body;
    if (body) {
      const available = this.getAvailableFonts(globalThis.document);
      const { noteFont, noteSize } = classroomOrNull || {};
      if (available.includes(noteFont)) {
        body.dataset.shakthiFont = 'on';
        body.style.setProperty('--sh-note-font', JSON.stringify(noteFont) + ', var(--font-text-theme, serif)');
      } else {
        delete body.dataset.shakthiFont;
        body.style.removeProperty('--sh-note-font');
      }
      if (Number.isInteger(noteSize) && noteSize >= 16 && noteSize <= 24) {
        body.dataset.shakthiSize = 'on';
        body.style.setProperty('--sh-note-size', noteSize + 'px');
      } else {
        delete body.dataset.shakthiSize;
        body.style.removeProperty('--sh-note-size');
      }
    }
    this.applyPreset(classroomOrNull?.paperPreset ?? this.plugin?.store?.data?.defaultPaperPreset,
      (classroomOrNull ? classroomOrNull.paperOverlayOnReader : this.plugin?.store?.data?.defaultReaderOverlay) !== false);
  }

  applyPreset(presetId, readerOverlay = true) {
    if (typeof document === 'undefined' || !document.body) return;
    this.installStyles(document);
    const id = resolvePresetId(presetId);
    const { body } = document;
    body.dataset.shakthiPaper = id;
    body.dataset.shakthiReaderOverlay = readerOverlay !== false ? 'on' : 'off';
    setPaperVariables(body, id);
  }

  renderSwatchSelector(containerEl, currentPresetId, readerOverlay, onChange) {
    const doc = containerEl.ownerDocument;
    this.installStyles(doc);
    let presetId = resolvePresetId(currentPresetId);

    const root = doc.createElement('div');
    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'shakthi-paper-selector';
    const preview = doc.createElement('span');
    preview.className = 'shakthi-paper-swatch';
    preview.setAttribute('aria-hidden', 'true');
    preview.textContent = 'Aa';
    const title = doc.createElement('span');
    trigger.append(preview, title);

    const popover = doc.createElement('div');
    popover.className = 'shakthi-paper-popover';
    popover.setAttribute('popover', 'auto');
    popover.setAttribute('role', 'group');
    popover.setAttribute('aria-label', 'Paper presets');
    trigger.popoverTargetElement = popover;
    trigger.addEventListener('click', () => {
      const bounds = trigger.getBoundingClientRect();
      const { clientWidth, clientHeight } = doc.documentElement;
      const width = Math.min(768, clientWidth - 16);
      popover.style.left = `${Math.max(8, Math.min(bounds.left, clientWidth - width - 8))}px`;
      const below = clientHeight - bounds.bottom - 12;
      const above = bounds.top - 12;
      if (above > below) {
        popover.style.top = 'auto';
        popover.style.bottom = `${clientHeight - bounds.top + 4}px`;
        popover.style.maxHeight = `${above}px`;
      } else {
        popover.style.top = `${bounds.bottom + 4}px`;
        popover.style.bottom = 'auto';
        popover.style.maxHeight = `${below}px`;
      }
    });

    popover.addEventListener('toggle', event => {
      if (event.newState === 'open') popover.scrollTop = 0;
    });
    const options = doc.createElement('div');
    options.className = 'shakthi-paper-options';
    const overlayLabel = doc.createElement('label');
    overlayLabel.className = 'shakthi-paper-overlay-toggle';
    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = readerOverlay !== false;
    overlayLabel.append(checkbox, SOFTEN_READER);

    const buttons = new Map();
    const updatePreview = () => {
      title.textContent = PAPER_PRESETS[presetId].label;
      trigger.setAttribute('aria-label', 'Paper preset: ' + title.textContent);
      setPaperVariables(preview, presetId);
      for (const [id, button] of buttons) button.setAttribute('aria-pressed', String(id === presetId));
    };
    const notify = () => onChange({ presetId, readerOverlay: checkbox.checked });

    const appendPreset = (id, preset) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'shakthi-paper-option';
      button.setAttribute('aria-label', preset.label);
      const swatch = preview.cloneNode(false);
      swatch.textContent = '';
      setPaperVariables(swatch, id);
      for (const [kind, text] of [
        ['title', preset.label], ['prose', 'A page of notes'],
        ['ui', 'Chapter 6 · Key ideas'], ['code', 'x = f(t)  // 012345'],
      ]) {
        const sample = doc.createElement('span');
        sample.className = 'sh-paper-' + kind;
        sample.textContent = text;
        swatch.append(sample);
      }
      button.append(swatch);
      button.addEventListener('click', () => {
        popover.hidePopover();
        trigger.focus();
        if (presetId === id) return;
        presetId = id;
        updatePreview();
        notify();
      });
      buttons.set(id, button);
      options.append(button);
    };
    for (const [label, presets] of [['Notebooks', NOTEBOOKS], ['Light papers', LIGHT_PAPERS], ['Dark papers', DARK_PAPERS]]) {
      const heading = doc.createElement('h3');
      heading.textContent = label;
      if (presets === DARK_PAPERS) heading.className = 'sh-dark-section';
      options.append(heading);
      for (const [id, preset] of Object.entries(presets)) appendPreset(id, preset);
    }
    checkbox.addEventListener('change', notify);
    updatePreview();
    popover.append(options, overlayLabel);
    root.append(trigger, popover);
    containerEl.append(root);
    return root;
  }
}

module.exports = { fonts, parseVaultFont, PaperManager, PAPER_PRESETS };
