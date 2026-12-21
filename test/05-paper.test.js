const assert = require('node:assert/strict');
const test = require('node:test');
const { PAPER_PRESETS, PaperManager, parseVaultFont } = require('../src/lib/paper');

class Element {
  constructor(tagName, doc) {
    this.tagName = tagName;
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.events = new Map();
    this.properties = new Map();
    this.style = {
      setProperty: (name, value) => this.properties.set(name, value),
      removeProperty: name => this.properties.delete(name),
    };
  }

  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  addEventListener(name, listener) { this.events.set(name, listener); }
  getBoundingClientRect() { return { left: 20, top: 100, bottom: 130 }; }
  hidePopover() { this.popoverHidden = true; }
  focus() { this.ownerDocument.activeElement = this; }
  remove() { this.removed = true; }

  cloneNode() {
    const clone = new Element(this.tagName, this.ownerDocument);
    clone.className = this.className;
    clone.attributes = new Map(this.attributes);
    clone.textContent = this.textContent;
    return clone;
  }
}

function mockDocument() {
  const doc = {
    createElement: tagName => new Element(tagName, doc),
    documentElement: { clientWidth: 800, clientHeight: 600 },
    defaultView: { getComputedStyle: () => ({ fontSize: '16px' }) },
  };
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  return doc;
}

test('catalog includes the paper stocks and their ink and texture settings', () => {
  const warm = [
    'classic-matte', 'sunbaked-parchment', 'whisper-weave', 'painters-press',
    'dotted-grid', 'engineering-grid', 'vellum-mist', 'sunlight', 'mint', 'doodles',
  ];
  const stocks = Object.values(PAPER_PRESETS).slice(1);
  assert.equal(stocks.length, 46);
  assert.equal(new Set(stocks.map(p => p.bg)).size, 46);
  assert.ok(new Set(stocks.map(p => p.pattern)).size >= 22);
  assert.equal(Object.keys(PAPER_PRESETS)[0], 'none');
  assert.equal(new Set(warm.map(id => PAPER_PRESETS[id].bg)).size, warm.length);
  for (const id of warm) assert.equal(PAPER_PRESETS[id].fg, '#1f1e1b');
  assert.equal(PAPER_PRESETS['carbon-ledger'].bg, '#1d2024');
  assert.equal(PAPER_PRESETS['monastic-felt'].bg, '#221f26');
  for (const id of ['carbon-ledger', 'monastic-felt']) assert.equal(PAPER_PRESETS[id].fg, '#e4e2dd');
  for (const id of ['whisper-weave', 'dotted-grid', 'engineering-grid', 'carbon-ledger']) {
    assert.match(PAPER_PRESETS[id].pattern, /^url\("data:image\/svg\+xml,%3Csvg/);
    assert.match(PAPER_PRESETS[id].size, /^\d+px \d+px$/);
  }
  for (const [id, preset] of Object.entries(PAPER_PRESETS)) {
    assert.ok(preset.grainOpacity >= 0 && preset.grainOpacity < 1);
    assert.equal(preset.grainOpacity === 0, id === 'none');
  }
});

test('classroom application sets all body variables and keeps the same paper colors in either theme', t => {
  const doc = mockDocument();
  const oldDocument = global.document;
  global.document = doc;
  t.after(() => {
    if (oldDocument === undefined) delete global.document;
    else global.document = oldDocument;
  });

  let unload;
  const paper = new PaperManager({
    store: { data: { defaultPaperPreset: 'vellum-mist' } },
    register: callback => { unload = callback; },
  });
  const stock = PAPER_PRESETS['engineering-grid'];
  for (const theme of ['theme-light', 'theme-dark']) {
    doc.body.className = theme;
    paper.applyClassroomSurface({ paperPreset: 'engineering-grid' });
    assert.equal(doc.body.className, theme);
    assert.deepEqual(doc.body.dataset, { shakthiPaper: 'engineering-grid', shakthiReaderOverlay: 'on' });
    assert.deepEqual(Object.fromEntries(doc.body.properties), {
      '--shakthi-paper-bg': stock.bg,
      '--shakthi-paper-fg': stock.fg,
      '--shakthi-paper-pattern': stock.pattern,
      '--shakthi-paper-size': stock.size,
      '--shakthi-grain-opacity': String(stock.grainOpacity),
    });
  }

  paper.applyClassroomSurface({ paperPreset: 'carbon-ledger', paperOverlayOnReader: false });
  assert.deepEqual(doc.body.dataset, { shakthiPaper: 'carbon-ledger', shakthiReaderOverlay: 'off' });
  assert.equal(doc.body.properties.get('--shakthi-paper-fg'), '#e4e2dd');
  paper.applyPreset('constructor');
  assert.deepEqual(doc.body.dataset, { shakthiPaper: 'none', shakthiReaderOverlay: 'on' });
  assert.equal(doc.body.properties.get('--shakthi-paper-pattern'), 'none');
  paper.applyClassroomSurface(null);
  assert.deepEqual(doc.body.dataset, { shakthiPaper: 'vellum-mist', shakthiReaderOverlay: 'on' });

  assert.equal(doc.head.children.length, 1);
  const [sheet] = doc.head.children;
  assert.match(sheet.textContent, /feTurbulence/);
  assert.match(sheet.textContent, /\[data-type="pdf"\] > \.view-content::after/);
  assert.doesNotMatch(sheet.textContent, /shakthi-web-view/);
  assert.match(sheet.textContent, /pointer-events: none/);
  unload();
  assert.ok(sheet.removed);
  assert.deepEqual(doc.body.dataset, {});
  assert.equal(doc.body.properties.size, 0);
});

test('the swatch selector connects the trigger to the popover and emits both settings', () => {
  const doc = mockDocument();
  const container = doc.createElement('section');
  const changes = [];
  const paper = new PaperManager({});
  const selector = paper.renderSwatchSelector(container, 'whisper-weave', false, value => changes.push(value));
  assert.equal(container.children[0], selector);

  const [trigger, popover] = selector.children;
  const [preview, title] = trigger.children;
  const [options, overlayLabel] = popover.children;
  const [checkbox, label] = overlayLabel.children;
  assert.equal(trigger.popoverTargetElement, popover);
  assert.equal(popover.attributes.get('popover'), 'auto');
  assert.equal(popover.className, 'shakthi-paper-popover');
  assert.equal(title.textContent, 'Whisper Weave');
  assert.equal(preview.properties.get('--shakthi-paper-pattern'), PAPER_PRESETS['whisper-weave'].pattern);
  assert.equal(checkbox.checked, false);
  assert.equal(label, 'Soften websites and PDFs');
  const headings = options.children.filter(el => el.tagName === 'h3');
  assert.deepEqual(headings.map(el => el.textContent), ['Notebooks', 'Light papers', 'Dark papers']);
  const buttons = options.children.filter(el => el.tagName === 'button');
  assert.equal(buttons.length, Object.keys(PAPER_PRESETS).length);
  assert.equal(buttons[0].attributes.get('aria-label'), 'Sky Blue Dots');
  assert.equal(buttons[1].attributes.get('aria-label'), 'Legal Yellow');
  const ids = Object.keys(PAPER_PRESETS);
  for (const id of ids) {
    const button = buttons.find(el => el.attributes.get('aria-label') === PAPER_PRESETS[id].label);
    assert.equal(button.attributes.get('aria-label'), PAPER_PRESETS[id].label);
    assert.equal(button.children.length, 1);
    const samples = button.children[0].children;
    assert.equal(samples[0].textContent, PAPER_PRESETS[id].label);
    assert.deepEqual(samples.map(s => s.className), [
      'sh-paper-title', 'sh-paper-prose', 'sh-paper-ui', 'sh-paper-code',
    ]);
    assert.equal(button.attributes.get('aria-pressed'), String(id === 'whisper-weave'));
  }

  trigger.events.get('click')();
  assert.equal(popover.style.top, '134px');
  const ledger = buttons.find(el => el.attributes.get('aria-label') === 'Carbon Ledger');
  ledger.events.get('click')();
  assert.equal(ledger.attributes.get('aria-pressed'), 'true');
  assert.equal(title.textContent, 'Carbon Ledger');
  assert.equal(preview.properties.get('--shakthi-paper-bg'), '#1d2024');
  assert.equal(doc.activeElement, trigger);
  assert.ok(popover.popoverHidden);

  checkbox.checked = true;
  checkbox.events.get('change')();
  assert.deepEqual(changes, [
    { presetId: 'carbon-ledger', readerOverlay: false },
    { presetId: 'carbon-ledger', readerOverlay: true },
  ]);
});

test('paper ink has strong contrast and the image backing only applies on dark paper', () => {
  const luminance = hex => hex.slice(1).match(/../g).reduce((sum, pair, i) => {
    const value = parseInt(pair, 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  }, 0);
  const doc = mockDocument();
  new PaperManager({}).installStyles(doc);
  const css = doc.head.children[0].textContent;
  assert.match(css, /image-embed img[^{]+\{\s*background-color: #fbfcfe/);
  // A bare :not() gave the base rule an extra attribute and overrode dark ink.
  assert.match(css, /body\[data-shakthi-paper\]:where\(:not\(\[data-shakthi-paper="none"\]\)\)[^{]+> \.view-content/);
  const dark = css.split('color-scheme: dark;')[1].split('}')[0];
  const links = [...dark.matchAll(/--link-color(?:-hover)?: (#[a-f0-9]{6});/g)].map(m => m[1]);
  assert.equal(links.length, 2);
  assert.match(dark, /--link-external-color: var\(--link-color\)/);
  assert.match(dark, /--link-external-color-hover: var\(--link-color-hover\)/);
  const lightLinks = [...css.matchAll(/--text-accent(?:-hover)?: (#[a-f0-9]{6});/g)].slice(0, 2).map(m => m[1]);
  for (const [id, stock] of Object.entries(PAPER_PRESETS)) {
    if (id === 'none') continue;
    const bg = luminance(stock.bg), fg = luminance(stock.fg);
    assert.ok((Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05) >= 7, id);
    assert.equal(css.includes('[data-shakthi-paper="' + id + '"]'), bg < fg, id);
    for (const color of bg < fg ? links : lightLinks) {
      const ink = luminance(color);
      assert.ok((Math.max(bg, ink) + .05) / (Math.min(bg, ink) + .05) >= 4.5, id + ' link ' + color);
    }
  }
});

test('vault fonts from fonts/ are parsed, registered via @font-face, and available in the picker', () => {
  assert.deepEqual(parseVaultFont('fonts/JetBrainsMonoNerdFont-BoldItalic.ttf'), {
    family: 'JetBrainsMono Nerd Font', weight: '700', style: 'italic', format: 'truetype',
    path: 'fonts/JetBrainsMonoNerdFont-BoldItalic.ttf',
  });
  assert.deepEqual(parseVaultFont('fonts/Consolas/Consolaz.ttf'), {
    family: 'Consolas', weight: '700', style: 'italic', format: 'truetype',
    path: 'fonts/Consolas/Consolaz.ttf',
  });
  assert.deepEqual(parseVaultFont('fonts/RecMonoCasual-Regular-1.085.ttf'), {
    family: 'Rec Mono Casual', weight: '400', style: 'normal', format: 'truetype',
    path: 'fonts/RecMonoCasual-Regular-1.085.ttf',
  });
  assert.equal(parseVaultFont('fonts/Recursive/Recursive_Desktop/separate_statics/OTF/Foo.otf'), null);

  const doc = mockDocument();
  const paper = new PaperManager({
    app: {
      vault: {
        getFiles: () => [
          { path: 'fonts/FiraCodeNerdFont-Regular.ttf' },
          { path: 'fonts/FiraCodeNerdFont-Bold.ttf' },
          { path: 'fonts/Recursive[CASL,CRSV,MONO,slnt,wght].ttf' },
        ],
        adapter: { getResourcePath: p => 'app://local/' + p },
      },
    },
  });
  const available = paper.getAvailableFonts(doc);
  assert.ok(available.includes('FiraCode Nerd Font'));
  assert.ok(available.includes('Recursive'));
  assert.equal(doc.head.children.length, 1);
  assert.match(doc.head.children[0].textContent, /@font-face\{font-family:"FiraCode Nerd Font"/);
  assert.match(doc.head.children[0].textContent, /font-weight:100 900/);
});
