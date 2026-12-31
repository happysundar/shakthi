const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');
const { BookNotes } = require('../src/lib/book-notes');

const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function loadExplorer(t) {
  const orig = Module._load;
  let lastPicker = null;
  t.after(() => { Module._load = orig; });
  Module._load = function (name, ...args) {
    if (name === 'obsidian') {
      return {
        PluginSettingTab: class {},
        Menu: class {
          constructor() { this.items = []; }
          addItem(fn) {
            const item = {
              setTitle(t) { this.title = t; return this; },
              setIcon(i) { this.icon = i; return this; },
              onClick(cb) { this.click = cb; return this; },
            };
            fn(item);
            this.items.push(item);
            return this;
          }
          addSeparator() {}
          showAtPosition() {}
          showAtMouseEvent() {}
        },
        Notice: class {},
        Modal: class {},
        Setting: class {},
        FuzzySuggestModal: class {
          setPlaceholder(p) { this.placeholder = p; }
          open() { lastPicker = this; }
        },
        setIcon(el, name) { el.dataset.icon = name; },
      };
    }
    return orig.call(this, name, ...args);
  };
  delete require.cache[require.resolve('../src/lib/explorer')];
  return { ...require('../src/lib/explorer'), getLastPicker: () => lastPicker };
}

function makeDomNode(tag = 'div', opts = {}) {
  const el = {
    tagName: tag.toUpperCase(),
    className: opts.cls || '',
    textContent: opts.text || '',
    dataset: {},
    style: {},
    children: [],
    attributes: { ...(opts.attr || {}) },
    classList: {
      _set: new Set((opts.cls || '').split(/\s+/).filter(Boolean)),
      add(...names) { names.forEach(n => this._set.add(n)); el.className = [...this._set].join(' '); },
      remove(...names) { names.forEach(n => this._set.delete(n)); el.className = [...this._set].join(' '); },
      toggle(name, force) {
        const next = force === undefined ? !this._set.has(name) : Boolean(force);
        if (next) this._set.add(name); else this._set.delete(name);
        el.className = [...this._set].join(' ');
      },
      contains(name) { return this._set.has(name); },
    },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k]; },
    prepend(child) { this.children.unshift(child); child.parentElement = this; },
    append(...nodes) { nodes.forEach(n => { if (typeof n === 'object') { n.parentElement = this; this.children.push(n); } }); },
    createEl(childTag, childOpts = {}) {
      const child = makeDomNode(childTag, childOpts);
      child.parentElement = this;
      child.ownerDocument = this.ownerDocument;
      this.children.push(child);
      return child;
    },
    createDiv(childOpts = {}) { return this.createEl('div', childOpts); },
    createSpan(childOpts = {}) { return this.createEl('span', childOpts); },
    addClass(name) { this.classList.add(name); },
    removeClass(name) { this.classList.remove(name); },
    replaceChildren() { this.children = []; },
    addEventListener() {},
    hidePopover() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 28, width: 100, height: 28 }; },
    querySelectorAll( pred) {
      const out = [];
      const visit = node => {
        for (const c of node.children || []) {
          if (typeof pred === 'function' ? pred(c) : (pred === '[data-shakthi-control]' && c.dataset?.shakthiControl)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    },
    querySelector(pred) { return this.querySelectorAll(pred)[0] || null; },
    contains() { return false; },
  };
  el.ownerDocument = {
    activeElement: null,
    documentElement: { clientWidth: 320, clientHeight: 800 },
    createElement: t => makeDomNode(t),
  };
  return el;
}

test('active book card renders Variant B two-pill strip with save icon, activates book view on click, and exposes menu actions', async t => {
  const { ExplorerManager, getLastPicker } = loadExplorer(t);
  const zipline = {
    id: 'z1',
    title: 'Approaches To Streaming Features (zipline)',
    url: 'https://www.zipline.ai/blog/approaches-to-streaming-features',
  };
  const feastPdf = 'Feast.pdf';
  const noteFile = {
    path: '📚 Book Notes/Approaches To Streaming Features/zipline_streaming_feature_notes.md',
    name: 'zipline_streaming_feature_notes.md',
    basename: 'zipline_streaming_feature_notes',
    stat: { mtime: 50 },
  };
  const folderNode = {
    path: '📚 Book Notes/Approaches To Streaming Features',
    children: [noteFile],
  };
  const zKey = 'web:https://www.zipline.ai/blog/approaches-to-streaming-features';
  const classroom = {
    id: 'room-1',
    name: 'Feature Store Topics',
    websites: [zipline],
    pdfPaths: [feastPdf],
    pdfStates: { [feastPdf]: { page: 14 } },
    notePaths: [],
    canvasPaths: [],
    folderPaths: [folderNode.path],
    chapterDirs: { [zKey]: folderNode.path },
    doneMaterials: [],
    removedMaterials: [],
    activeBookKey: zKey,
    bookLayouts: {
      [zKey]: {
        manualLayout: { mode: 'split', leftFiles: [noteFile.path], rightItems: [{ kind: 'web', id: 'z1', url: zipline.url }], updatedAt: 100 },
      },
    },
  };
  const calls = { activated: [], saved: [], restored: [] };
  const plugin = {
    app: {
      vault: {
        getAbstractFileByPath: p => p === folderNode.path ? folderNode : p === noteFile.path ? noteFile : p === feastPdf ? { path: feastPdf } : null,
      },
      metadataCache: { getFileCache: () => null },
      workspace: { getLeavesOfType: () => [] },
    },
    store: {
      data: { classrooms: [classroom], activeClassroomId: classroom.id },
      getClassroom: id => id === classroom.id ? classroom : null,
      save: async () => {},
    },
    layout: {
      enqueue: fn => fn(),
      activateBook: async (roomId, book) => { calls.activated.push([roomId, book.key]); },
      saveBookLayout: async (roomId, key) => { calls.saved.push([roomId, key]); },
      restoreBookLayout: async (roomId, key) => { calls.restored.push([roomId, key]); },
      pinNoteToBook: async (roomId, book, path) => { calls.pinned = [roomId, book.key, path]; },
    },
    tracker: { renderStudyBar() {} },
    renderPaperSelector() {},
  };
  plugin.bookNotes = new BookNotes(plugin);
  const explorer = new ExplorerManager(plugin);
  const panel = makeDomNode('section', { cls: 'shakthi-classroom-panel' });
  const action = (parent, key, icon, label, handler) => {
    const button = parent.createEl('button', { text: label });
    button.dataset.shakthiControl = key;
    const iconSpan = button.createSpan({ cls: 'shakthi-btn-icon' });
    iconSpan.dataset.icon = icon;
    if (handler) button.onclick = () => explorer.run(handler);
    return button;
  };
  explorer.renderLibrary(panel, classroom, action, () => {});

  const controls = panel.querySelectorAll('[data-shakthi-control]');
  const byControl = key => controls.find(c => c.dataset.shakthiControl === key);

  const zBookBtn = byControl('book-' + zKey);
  assert.ok(zBookBtn, 'renders Zipline book button');
  assert.equal(zBookBtn.parentElement.getAttribute('aria-current'), 'true');

  const notePill = byControl('book-note-' + zKey);
  const savePill = byControl('save-book-' + zKey);
  assert.ok(notePill, 'renders paired note pill on active book card');
  assert.ok(savePill, 'renders Save view pill on active book card');
  assert.equal(notePill.children[0].dataset.icon, 'file-text');
  assert.ok(notePill.children.some(c => c.textContent === 'zipline_streaming_feature_notes'));
  assert.equal(savePill.children[0].dataset.icon, 'save', 'uses save icon, never pushpin');
  assert.equal(savePill.textContent, 'Save view');

  // Inactive book card does not render the active pair strip
  const fKey = 'pdf:Feast.pdf';
  assert.equal(byControl('save-book-' + fKey), undefined);

  // Clicking a book row activates that book's full view
  const fBookBtn = byControl('book-' + fKey);
  await fBookBtn.onclick({});
  assert.deepEqual(calls.activated, [['room-1', fKey]]);

  // Clicking Save view pill saves the book layout
  await savePill.onclick({});
  assert.deepEqual(calls.saved, [['room-1', zKey]]);

  // Clicking note pill opens picker and pins chosen note to the book
  notePill.onclick({});
  const picker = getLastPicker();
  assert.ok(picker, 'opened note picker');
  const items = picker.getItems();
  assert.equal(items[1].file.path, noteFile.path);
  picker.onChooseItem(items[1]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls.pinned, ['room-1', zKey, noteFile.path]);

  // Touched today renders as a collapsible <details> with chevron, stays in-memory only
  let storeSaves = 0;
  plugin.store.save = async () => { storeSaves++; };
  plugin.tracker.plugin = plugin;
  const { renderPanelTouchHistory } = require('../src/lib/calendar');
  const host = makeDomNode('div');
  renderPanelTouchHistory(host, explorer, classroom);
  const touchDetails = host.children[0];
  assert.equal(touchDetails.tagName, 'DETAILS');
  assert.equal(touchDetails.open, true);
  const summary = touchDetails.children[0];
  assert.equal(summary.tagName, 'SUMMARY');
  assert.equal(summary.children[0].dataset.icon, 'chevron-right');
  touchDetails.isConnected = true;
  touchDetails.open = false;
  touchDetails.ontoggle();
  assert.equal(explorer.closedGroups.has('Touched today'), true);
  assert.equal(storeSaves, 0, 'collapsing Touched today is never persisted to store');
  renderPanelTouchHistory(host, explorer, classroom);
  assert.equal(touchDetails.open, false, 'preserves collapsed state across in-memory repaints');
});

test('rendered active book card and two-pill strip fit narrow sidebars in light and dark themes', { skip: !fs.existsSync(chrome) }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shakthi-book-view-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const html = path.join(dir, 'card.html');
  const styles = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
  fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{--font-interface:Arial;margin:0}${styles}</style>
    <div class="shakthi-classroom-panel">
      <div class="sh-list">
        <div class="sh-material sh-library-book sh-outline-head" aria-current="true">
          <button class="sh-book-toggle" aria-label="Outline"><span class="sh-outline-arrow"><svg viewBox="0 0 24 24"></svg></span></button>
          <button class="sh-row sh-book-title-button">
            <span class="shakthi-btn-icon"><svg viewBox="0 0 24 24"></svg></span>
            <span class="sh-outline-label">
              <span>Approaches To Streaming Features (zipline)</span>
              <small class="sh-book-formats"><span><span><svg viewBox="0 0 24 24"></svg></span><span>Website · www.zipline.ai</span></span></small>
            </span>
          </button>
          <button class="sh-book-details"><span class="shakthi-btn-icon"><svg viewBox="0 0 24 24"></svg></span>Details</button>
          <button class="sh-more" aria-label="Material actions"><svg viewBox="0 0 24 24"></svg></button>
          <div class="sh-book-pair-strip">
            <button class="sh-book-note-pill"><span class="shakthi-btn-icon"><svg viewBox="0 0 24 24"></svg></span><span class="sh-book-note-label">zipline_streaming_feature_notes_very_long_filename</span></button>
            <button class="sh-book-save-pill"><span class="shakthi-btn-icon"><svg viewBox="0 0 24 24"></svg></span>Save view</button>
          </div>
        </div>
      </div>
    </div>
    <script>
      try {
        const panel = document.querySelector('.shakthi-classroom-panel');
        const card = panel.querySelector('.sh-library-book');
        const strip = panel.querySelector('.sh-book-pair-strip');
        const detailsBtn = panel.querySelector('.sh-book-details');
        const moreBtn = panel.querySelector('.sh-more');
        const notePill = panel.querySelector('.sh-book-note-pill');
        const savePill = panel.querySelector('.sh-book-save-pill');
        for (const scheme of ['light', 'dark']) {
          document.body.style.colorScheme = scheme;
          for (const width of [240, 320, 440]) {
            panel.style.width = width + 'px';
            for (const el of [panel, card, strip, notePill, savePill]) {
              if (el.scrollWidth > el.clientWidth + 1 || !el.clientHeight) {
                throw new Error(scheme + ' ' + width + 'px overflow on ' + el.className);
              }
            }
            const dRect = detailsBtn.getBoundingClientRect();
            const mRect = moreBtn.getBoundingClientRect();
            if (Math.abs(dRect.top - mRect.top) > 1) {
              throw new Error(scheme + ' ' + width + 'px top row controls wrapped');
            }
            const nRect = notePill.getBoundingClientRect();
            const sRect = savePill.getBoundingClientRect();
            if (Math.abs(nRect.top - sRect.top) > 1) {
              throw new Error(scheme + ' ' + width + 'px pills wrapped to separate lines');
            }
          }
        }
        document.body.dataset.result = 'passed';
      } catch (err) {
        document.body.dataset.result = err.message;
      }
    </script>`);
  const output = execFileSync(chrome, [
    '--headless', '--no-first-run', '--disable-background-networking',
    '--user-data-dir=' + path.join(dir, 'profile'), '--dump-dom', 'file://' + html,
  ], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(output.match(/data-result="([^"]+)"/)?.[1], 'passed');
});
