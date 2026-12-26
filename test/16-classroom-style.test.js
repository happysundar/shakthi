const test = require('node:test');
const assert = require('node:assert/strict');
const { classroomStyle, shrinkNativeImage, validCover } = require('../src/lib/classroom-style');
const { normalizeClassroom } = require('../src/lib/store');

test('classroomStyle suggests distinct icons and tones and keeps valid covers', () => {
  assert.deepEqual(classroomStyle({ name: 'Database Systems' }), { icon: 'database', tone: 'book', cover: null });
  assert.deepEqual(classroomStyle({ name: 'AI Agents in Action' }), { icon: 'bot', tone: 'book', cover: null });
  assert.deepEqual(classroomStyle({ name: 'Course Learning' }), { icon: 'graduation-cap', tone: 'course', cover: null });
  assert.deepEqual(classroomStyle({ name: 'Random Topic' }), { icon: 'book-open', tone: 'book', cover: null });

  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(classroomStyle({ name: 'Book', cover: png }).cover, png);
  assert.equal(classroomStyle({ name: 'Book', cover: 'https://example.com/a.png' }).cover, null);
  assert.equal(validCover('data:image/svg+xml;base64,PHN2Zz4='), false);
});

test('shrinkNativeImage scales down large book covers by longest side and rejects empty images', () => {
  assert.equal(shrinkNativeImage(null), null);
  assert.equal(shrinkNativeImage({ isEmpty: () => true }), null);

  let resizeArgs;
  const fakePng = 'data:image/png;base64,iVBORw0KGgo=';
  const portrait = {
    isEmpty: () => false,
    getSize: () => ({ width: 400, height: 600 }),
    resize(opts) { resizeArgs = opts; return { toDataURL: () => fakePng }; },
  };
  assert.equal(shrinkNativeImage(portrait), fakePng);
  assert.deepEqual(resizeArgs, { height: 128, quality: 'better' });

  const landscape = {
    isEmpty: () => false,
    getSize: () => ({ width: 800, height: 400 }),
    resize(opts) { resizeArgs = opts; return { toDataURL: () => fakePng }; },
  };
  assert.equal(shrinkNativeImage(landscape), fakePng);
  assert.deepEqual(resizeArgs, { width: 128, quality: 'better' });
});

test('normalizeClassroom preserves valid covers and drops invalid values', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(normalizeClassroom({ name: 'Book', cover: png }).cover, png);
  assert.equal(normalizeClassroom({ name: 'Book', cover: 'javascript:alert(1)' }).cover, null);
});

test('setClassroomArchived hides active classroom cleanly without deleting data and restores it', async () => {
  const Module = require('node:module');
  const orig = Module._load;
  let ExplorerManager;
  try {
    Module._load = function (id, ...args) {
      if (id === 'obsidian') return { Menu: class {}, Notice: class {}, Modal: class {}, Setting: class {}, setIcon() {}, FuzzySuggestModal: class {} };
      return orig.call(this, id, ...args);
    };
    ({ ExplorerManager } = require('../src/lib/explorer'));
  } finally { Module._load = orig; }

  const room = { id: 'r1', name: 'Finished Book', archived: false };
  let exited = 0, saved = 0, refreshed = 0;
  const explorer = new ExplorerManager({
    app: { workspace: {} },
    store: { data: { classrooms: [room], activeClassroomId: 'r1', lastClassroomId: 'r1' }, save: async () => { saved++; } },
    layout: { exitClassroom: async () => { exited++; } },
  });
  explorer.refresh = () => { refreshed++; };

  await explorer.setClassroomArchived(room, true);
  assert.equal(exited, 1);
  assert.equal(saved, 1);
  assert.equal(refreshed, 1);
  assert.equal(room.archived, true);
  assert.equal(explorer.plugin.store.data.classrooms.length, 1);
  assert.equal(explorer.plugin.store.data.lastClassroomId, null);

  await explorer.setClassroomArchived(room, false);
  assert.equal(room.archived, false);
  assert.equal(saved, 2);

  // Non-archived classrooms cannot be deleted via deleteArchivedClassroom
  await explorer.deleteArchivedClassroom(room, { defaultView: { confirm: () => true } });
  assert.equal(explorer.plugin.store.data.classrooms.length, 1);

  // Once archived, deleteArchivedClassroom removes only the classroom entry after confirmation
  await explorer.setClassroomArchived(room, true);
  await explorer.deleteArchivedClassroom(room, { defaultView: { confirm: () => false } });
  assert.equal(explorer.plugin.store.data.classrooms.length, 1);
  await explorer.deleteArchivedClassroom(room, { defaultView: { confirm: () => true } });
  assert.equal(explorer.plugin.store.data.classrooms.length, 0);

  // exitShakthi hides the panel and exits any active classroom
  explorer.plugin.getActiveClassroom = () => ({ id: 'r1' });
  await explorer.exitShakthi();
  assert.equal(explorer.hidden, true);
  assert.equal(exited, 4);
});

test('promptClassroomAppearance renders color swatches, live-previews tone/icon on the classroom list, and reverts on cancel', async () => {
  const Module = require('node:module');
  const orig = Module._load;
  let lastModal, dropChange, buttons = [];
  function makeNode() {
    const children = [];
    const attrs = {};
    const node = {
      dataset: {},
      children,
      createEl(tag, opts = {}) {
        const child = makeNode();
        child.tagName = tag;
        child.cls = opts.cls;
        if (opts.attr) {
          for (const [k, v] of Object.entries(opts.attr)) {
            attrs[k] = v;
            if (k.startsWith('data-')) child.dataset[k.slice(5)] = v;
          }
        }
        children.push(child);
        return child;
      },
      createDiv(opts) { return node.createEl('div', opts); },
      createSpan(opts) { return node.createEl('span', opts); },
      setAttribute(k, v) { attrs[k] = v; },
      getAttribute(k) { return attrs[k]; },
      querySelectorAll(sel) {
        const cls = sel.replace(/^\./, '');
        const found = [];
        const walk = n => {
          for (const c of n.children || []) {
            if (c.cls === cls) found.push(c);
            walk(c);
          }
        };
        walk(node);
        return found;
      },
    };
    return node;
  }
  class FakeModal {
    constructor() {
      this.contentEl = makeNode();
      this.modalEl = { addClass() {} };
      lastModal = this;
    }
    setTitle() {}
    open() {}
    close() { this.onClose?.(); }
  }
  class FakeSetting {
    constructor(parent) {
      this.controlEl = parent.createDiv({ cls: 'setting-item-control' });
    }
    setName() { return this; }
    addDropdown(cb) {
      const drop = {
        addOption() { return drop; },
        setValue() { return drop; },
        onChange(fn) { dropChange = fn; return drop; },
      };
      cb(drop);
      return this;
    }
    addButton(cb) {
      const b = {
        setButtonText(t) { b.text = t; return b; },
        setCta() { return b; },
        onClick(fn) { b.click = fn; return b; },
      };
      cb(b);
      buttons.push(b);
      return this;
    }
  }
  let ExplorerManager;
  try {
    Module._load = function (id, ...args) {
      if (id === 'obsidian') return { Menu: class {}, Notice: class {}, Modal: FakeModal, Setting: FakeSetting, setIcon() {}, FuzzySuggestModal: class {} };
      return orig.call(this, id, ...args);
    };
    delete require.cache[require.resolve('../src/lib/explorer')];
    ({ ExplorerManager } = require('../src/lib/explorer'));
  } finally { Module._load = orig; }

  const room = { id: 'r1', name: 'Context Engineering', icon: 'book-open', tone: 'course' };
  let saved = 0, refreshed = 0;
  const explorer = new ExplorerManager({
    app: { workspace: {} },
    store: { data: { classrooms: [room] }, save: async () => { saved++; } },
    layout: {},
  });
  explorer.refresh = () => { refreshed++; };

  explorer.promptClassroomAppearance(room);
  const swatches = lastModal.contentEl.querySelectorAll('.sh-tone-swatch');
  assert.equal(swatches.length, 5);

  const videoSwatch = swatches.find(s => s.dataset.tone === 'video');
  videoSwatch.onclick();
  assert.equal(room.tone, 'video');
  assert.equal(videoSwatch.getAttribute('aria-pressed'), 'true');
  assert.equal(refreshed, 1);
  assert.equal(saved, 0);

  dropChange('brain');
  assert.equal(room.icon, 'brain');
  assert.equal(refreshed, 2);

  // Cancel reverts the live preview back to the original icon and tone
  buttons.find(b => b.text === 'Cancel').click();
  assert.equal(room.tone, 'course');
  assert.equal(room.icon, 'book-open');
  assert.equal(saved, 0);
  assert.equal(refreshed, 3);

  // Saving persists the previewed tone
  buttons = [];
  explorer.promptClassroomAppearance(room);
  lastModal.contentEl.querySelectorAll('.sh-tone-swatch').find(s => s.dataset.tone === 'video').onclick();
  await buttons.find(b => b.text === 'Save').click();
  assert.equal(room.tone, 'video');
  assert.equal(saved, 1);
});

test('cover paste reads browser images when Electron has no clipboard and prefers paste files', async () => {
  const { readClipboardCover } = require('../src/lib/classroom-style');
  const png = 'data:image/png;base64,YQ==';
  const electron = { nativeImage: { createFromBuffer: bytes => ({ toDataURL: () => 'data:image/png;base64,' + bytes.toString('base64') }) } };
  const file = new Blob(['a'], { type: 'image/png' });
  const clipboard = { read: async () => [{ types: ['text/plain', 'image/png'], getType: () => file }] };
  assert.equal(await readClipboardCover(null, clipboard, electron), png);
  const denied = { read: async () => { throw Error('denied'); } };
  assert.equal(await readClipboardCover(file, denied, electron), png);
  await assert.rejects(readClipboardCover(null, denied, electron), /Cannot read/);
  assert.equal(await readClipboardCover(null, { read: async () => [] }, electron), null);
});
