const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const load = Module._load;
let LayoutManager;
try {
  Module._load = function(name, ...args) {
    if (name === 'obsidian') return { ItemView: class {} };
    return load.call(this, name, ...args);
  };
  ({ LayoutManager } = require('../src/lib/layout'));
} finally {
  Module._load = load;
}

const VIEW = 'shakthi-web-view';
function fixture() {
  const rootSplit = { children: [], setDirection(value) { this.direction = value; } };
  const workspace = Object.assign(new EventEmitter(), {
    rootSplit,
    layoutReady: true,
    createLeafInParent(parent, index) {
      if (parent === rootSplit) {
        const group = {
          children: [], currentTab: 0,
          removeChild(leaf) {
            this.children.splice(this.children.indexOf(leaf), 1);
            if (!this.children.length) rootSplit.children.splice(rootSplit.children.indexOf(this), 1);
          },
          insertChild(index, leaf) { leaf.parent = this; this.children.splice(index, 0, leaf); },
          selectTab(leaf) { this.currentTab = this.children.indexOf(leaf); },
          setDimension(size) { this.size = size; },
        };
        parent.children.splice(index, 0, group);
        return this.createLeafInParent(group, 0);
      }
      const leaf = {
        parent, type: 'empty', state: {},
        getViewState() { return { type: this.type, state: this.state }; },
        async openFile(file) {
          this.type = file.path.endsWith('.md') ? 'markdown' : 'canvas';
          this.state = { file: file.path };
          this.view = { file, editor: this.type === 'markdown' ? {} : undefined };
        },
        detach() {
          this.parent.removeChild(this);
        },
      };
      parent.children.splice(index, 0, leaf);
      this.setActiveLeaf(leaf);
      return leaf;
    },
    createLeafBySplit(leaf, direction, before = false) {
      assert.equal(direction, 'vertical');
      return this.createLeafInParent(rootSplit, rootSplit.children.indexOf(leaf.parent) + (before ? 0 : 1));
    },
    setActiveLeaf(leaf) {
      this.activeLeaf = leaf;
      leaf.parent.selectTab(leaf);
      this.emit('active-leaf-change', leaf);
    },
  });
  const folder = { path: 'Study', children: [] };
  const paths = ['Study/Earlier.md', 'Study/Latest.md', 'Notes/Ideas.md', 'Draw.canvas', 'Book.pdf'];
  const files = new Map(paths.map((path, index) => [path, { path, stat: { mtime: index } }]));
  files.set(folder.path, folder);
  const vault = Object.assign(new EventEmitter(), {
    getAbstractFileByPath: path => files.get(path),
    getMarkdownFiles: () => [...files.values()].filter(file => file.path.endsWith('.md')),
  });
  const classrooms = [
    { id: 'learn', folderPaths: ['Study'], notePaths: [], canvasPaths: [],
      websites: [{ id: 'course', url: 'https://example.com/course' }], pdfPaths: ['Book.pdf'],
      pdfStates: { 'Book.pdf': { page: 8, zoom: 1.5 } } },
    { id: 'draw', folderPaths: [], notePaths: ['Notes/Ideas.md'], canvasPaths: ['Draw.canvas'], websites: [] },
  ];
  const observed = { saves: 0, renames: [], syncs: 0, fetched: [], changes: [] };
  const plugin = {
    registerEvent() {},
    app: {
      workspace, vault,
      fileManager: {
        async renameFile(file, target) {
          observed.renames.push(target);
          files.delete(file.path);
          file.path = target;
          files.set(target, file);
        },
      },
    },
    store: {
      data: { classrooms, activeClassroomId: null },
      getClassroom: id => classrooms.find(classroom => classroom.id === id) ?? null,
      async save() { observed.saves++; },
    },
    webviewManager: {
      async prefetchClassroomCredentials(classroom) { observed.fetched.push(classroom.id); },
      async openUrlInLeaf(leaf, item) {
        leaf.type = VIEW;
        leaf.state = item;
      },
    },
    memory: {
      capturePdfLeafState: leaf => leaf.state,
      async openPdfAtSavedPage(leaf, file, state) {
        leaf.type = 'pdf';
        leaf.state = { file, page: state.page ?? 1, zoom: state.zoom ?? 1 };
      },
    },
    tracker: { recordActivity() {}, async syncToDailyNote() { observed.syncs++; } },
    onClassroomChanged: classroom => observed.changes.push(classroom?.id ?? null),
  };
  return { workspace, plugin, layout: new LayoutManager(plugin), classrooms, files, observed };
}

test('native classroom bookmarks survive snapshots without taking ownership of unrelated web tabs', async () => {
  const { layout, plugin, workspace, classrooms } = fixture();
  const room = classrooms[0];
  const site = room.websites[0];
  const leaf = workspace.createLeafInParent(workspace.rootSplit, 0);
  const other = workspace.createLeafInParent(leaf.parent, 1);
  for (const tab of [leaf, other]) {
    tab.type = 'webviewer';
    tab.state = { url: tab === leaf ? site.url : 'https://unrelated.example/' };
    tab.view = {};
  }
  const reader = {
    managed: true, state: { classroomId: room.id }, websiteEntry: () => site,
    currentUrl: () => leaf.state.url, captureProgress: async () => {},
  };
  const native = new Map([[leaf.view, reader]]);
  Object.assign(plugin.webviewManager, { native, readerFor: view => native.get(view) });
  const snapshot = await layout.captureClassroomLayout(room);
  assert.deepEqual(snapshot.rightItems.map(item => item.id), [site.id]);
  await layout.activateClassroom('draw');
  assert.ok(layout.rootLeaves().includes(other));
  assert.ok(!layout.rootLeaves().includes(leaf));
});

test('activation opens the most recent note on the left and all reading items on the right', async () => {
  const { layout, workspace, observed } = fixture();
  // A sidebar leaf containing a note never takes part in capture or replacement.
  const sidebar = {
    getViewState: () => ({ type: 'markdown', state: { file: 'Notes/Sidebar.md' } }),
    detach() { throw new Error('Sidebar leaf must stay open'); },
  };
  workspace.leftSplit = { children: [sidebar] };
  workspace.rightSplit = { children: [sidebar] };
  await layout.activateClassroom('learn');
  const groups = workspace.rootSplit.children;
  assert.equal(workspace.rootSplit.direction, 'vertical');
  assert.deepEqual(groups.map(group => group.size), [50, 50]);
  assert.equal(groups[0].children[0].state.file, 'Study/Latest.md');
  assert.deepEqual(groups[1].children.map(leaf => leaf.type), [VIEW, 'pdf']);
  assert.equal(groups[1].children[1].state.page, 8);
  assert.equal(groups[1].children[0].state.classroomId, 'learn');
  assert.deepEqual(observed.fetched, ['learn']);
});

test('switching classrooms snapshots tabs, live PDF progress, and selected tab on each side', async () => {
  const { layout, workspace, classrooms } = fixture();
  await layout.activateClassroom('learn');
  const note = await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  const pdf = await layout.openWebsiteOrPdfInRightPane({ kind: 'pdf', file: 'Book.pdf' });
  pdf.state.page = 41;
  await layout.activateClassroom('draw');
  assert.deepEqual(classrooms[0].savedLayout.leftFiles, ['Study/Latest.md', 'Notes/Ideas.md']);
  assert.equal(classrooms[0].savedLayout.activeLeftFile, note.state.file);
  assert.equal(classrooms[0].savedLayout.activeRightIndex, 1);
  assert.equal(classrooms[0].pdfStates['Book.pdf'].page, 41);
  await layout.activateClassroom('learn');
  const [left, right] = workspace.rootSplit.children;
  assert.equal(left.children[left.currentTab].state.file, note.state.file);
  assert.equal(right.children[right.currentTab].state.page, 41);
  assert.equal(workspace.activeLeaf, right.children[1]);
  await layout.activateClassroom('learn', { reset: true });
  assert.deepEqual(classrooms[0].savedLayout.leftFiles, ['Study/Latest.md']);
});

test('exiting saves the current layout and leaves every open leaf alone', async () => {
  const { layout, workspace, plugin, classrooms, observed } = fixture();
  await layout.activateClassroom('draw');
  const leaves = layout.rootLeaves();
  await layout.exitClassroom();
  assert.deepEqual(layout.rootLeaves(), leaves);
  assert.equal(workspace.activeLeaf, leaves[0]);
  assert.equal(plugin.store.data.activeClassroomId, null);
  assert.deepEqual(classrooms[1].savedLayout.leftFiles, ['Notes/Ideas.md', 'Draw.canvas']);
  assert.deepEqual(observed.changes, ['draw', null]);
  assert.equal(observed.syncs, 1);
});

test('restoring an active classroom opens persisted tabs without replacing them with startup tabs', async () => {
  const { layout, workspace, plugin, classrooms, files } = fixture();
  const startup = workspace.createLeafInParent(workspace.rootSplit, 0);
  await startup.openFile(files.get('Study/Earlier.md'));
  plugin.store.data.activeClassroomId = 'learn';
  classrooms[0].savedLayout = { leftFiles: ['Notes/Ideas.md'], rightItems: [] };
  await layout.activateClassroom('learn', { restore: true });
  assert.deepEqual(classrooms[0].savedLayout.leftFiles, ['Notes/Ideas.md']);
});

test('vault creation moves only untitled root notes and preserves existing files', async t => {
  const { layout, plugin, files, observed } = fixture();
  plugin.store.data.activeClassroomId = 'learn';
  const existing = { path: 'Study/Untitled.md' };
  files.set(existing.path, existing);
  layout.start();
  t.after(() => layout.stop());

  const newFile = { path: 'Untitled.md' };
  for (const file of [{ path: 'Saved.md' }, { path: 'Other/Untitled.md' }, newFile]) {
    files.set(file.path, file);
    plugin.app.vault.emit('create', file);
  }
  await layout.queue;
  assert.deepEqual(observed.renames, ['Study/Untitled 1.md']);
  assert.equal(files.get(existing.path), existing);
  assert.equal(newFile.path, 'Study/Untitled 1.md');
});

test('a new classroom keeps previous tabs open without inheriting their resources', async () => {
  const { layout, classrooms } = fixture();
  await layout.activateClassroom('learn');
  const oldTabs = layout.rootLeaves();
  const blank = { id: 'blank', folderPaths: [], notePaths: [], canvasPaths: [], pdfPaths: [], websites: [] };
  classrooms.push(blank);
  await layout.activateClassroom('blank');
  assert.deepEqual(layout.rootLeaves(), oldTabs);
  assert.deepEqual(blank.savedLayout.leftFiles, []);
  assert.deepEqual(blank.savedLayout.rightItems, []);
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  await layout.snapshot(blank);
  assert.deepEqual(blank.savedLayout.leftFiles, ['Notes/Ideas.md']);
  assert.deepEqual(blank.savedLayout.rightItems, []);
});

test('Done filters open tabs, saved tabs and the newest note fallback', async () => {
  const { layout, classrooms } = fixture();
  const room = classrooms[0];
  await layout.activateClassroom('learn');
  room.doneMaterials = ['path:Study/Latest.md', 'path:Book.pdf', 'web:course'];
  const snapshot = await layout.captureClassroomLayout(room);
  assert.deepEqual(snapshot.rightItems, []);
  assert.deepEqual(snapshot.leftFiles, []);
  await layout.applyClassroomLayout(room);
  assert.deepEqual(layout.rootLeaves().map(l => l.state.file), ['Study/Earlier.md']);
});

test('full and split preserve the selected tabs and resized width across restore', async () => {
  const { layout, workspace, classrooms } = fixture();
  await layout.activateClassroom('learn');
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  const room = classrooms[0];
  const [left, right] = workspace.rootSplit.children;
  for (const [group, width] of [[left, 400], [right, 600]]) {
    group.containerEl = { getBoundingClientRect: () => ({ width }), classList: { remove() {}, add() {} } };
  }
  workspace.setActiveLeaf(right.children[1]);
  await layout.toggleLayout();
  assert.equal(room.savedLayout.leftWidth, 40);
  assert.equal(room.savedLayout.activeRightIndex, 1);
  assert.equal(room.savedLayout.activeLeftFile, 'Notes/Ideas.md');
  assert.equal(workspace.rootSplit.children.length, 1);
  await layout.openNoteOrCanvasInLeftPane('Study/Earlier.md');
  await layout.snapshot(room);
  await layout.activateClassroom('learn', { restore: true });
  assert.equal(workspace.rootSplit.children.length, 1);
  assert.equal(workspace.activeLeaf.state.file, 'Study/Earlier.md');
  await layout.toggleLayout();
  assert.deepEqual(workspace.rootSplit.children.map(group => group.size), [40, 60]);
  assert.equal(room.savedLayout.activeRightIndex, 1);
  assert.equal(workspace.activeLeaf.state.file, 'Study/Earlier.md');
  assert.equal(room.savedLayout.leftFiles.length, 3);
});

test('full mode keeps the focused note visible even when Obsidian skips refocusing the same leaf', async () => {
  const { layout, workspace } = fixture();
  await layout.activateClassroom('learn');
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  const note = workspace.activeLeaf;
  const activate = workspace.setActiveLeaf.bind(workspace);
  workspace.setActiveLeaf = leaf => { if (leaf !== workspace.activeLeaf) activate(leaf); };
  await layout.toggleLayout();
  assert.equal(note.parent.children[note.parent.currentTab], note);
});

test('unmanaged native web tabs survive restoration in the reader group', async () => {
  const { layout, workspace } = fixture();
  await layout.activateClassroom('learn');
  const native = workspace.createLeafInParent(workspace.rootSplit, 2);
  native.type = 'webviewer';
  native.state = { url: 'https://unrelated.example/' };
  await layout.activateClassroom('learn', { restore: true });
  assert.equal(workspace.rootSplit.children.length, 2);
  assert.equal(native.parent, layout.group('right'));
  assert.equal(layout.activeClassroom().savedLayout.rightItems.length, 2);
});

test('repair a bare note pane, reuse tabs and keep extra notes in the same group', async () => {
  const { layout, workspace, files } = fixture();
  const root = workspace.rootSplit;
  const reader = workspace.createLeafInParent(root, 0);
  reader.type = VIEW;
  reader.state = { url: 'https://example.com/course' };
  const bare = { parent: root, view: { file: files.get('Study/Earlier.md') },
    getViewState: () => ({ type: 'markdown', state: { file: 'Study/Earlier.md' } }),
    detach: () => root.children.splice(root.children.indexOf(bare), 1) };
  root.children.unshift(bare);
  const split = workspace.createLeafBySplit.bind(workspace);
  const create = workspace.createLeafInParent.bind(workspace);
  workspace.createLeafBySplit = (...args) => {
    assert.notEqual(args[0].parent, root);
    workspace.createLeafInParent = create;
    try { return split(...args); } finally { workspace.createLeafInParent = guarded; }
  };
  function guarded(parent, index) {
    assert.notEqual(parent, root, 'never insert a tab directly into a split');
    return create(parent, index);
  }
  workspace.createLeafInParent = guarded;
  await layout.activateClassroom('learn');
  const [notes, browser] = root.children;
  const second = await layout.openNoteOrCanvasInLeftPane('Study/Earlier.md');
  assert.equal(second.parent, notes);
  assert.equal(await layout.openNoteOrCanvasInLeftPane('Study/Earlier.md'), second);
  assert.equal(notes.children.length, 2);
  assert.equal(root.children.length, 2);
  const comparison = await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md', { compare: true });
  assert.equal(notes, comparison.parent);
  assert.equal(root.children[1], browser);
  assert.equal((await layout.openNoteOrCanvasInLeftPane('Study/Latest.md')).parent, notes);
  await layout.exitClassroom();
  await layout.activateClassroom('learn');
  assert.equal(root.children.length, 2);
  assert.equal(root.children[0].children.length, 3);
  assert.equal(root.children[1].children[0].type, VIEW);
});

test('manual layout survives autosave, reset, classroom switching and legacy restore', async () => {
  const { layout, workspace, classrooms } = fixture();
  const [room, other] = classrooms;
  await layout.activateClassroom(room.id);
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  const [left, right] = workspace.rootSplit.children;
  for (const [group, width] of [[left, 350], [right, 650]]) {
    group.containerEl = { getBoundingClientRect: () => ({ width }), classList: { remove() {}, add() {} } };
  }
  workspace.setActiveLeaf(right.children[1]);
  await layout.saveLayout(room.id);
  const original = structuredClone(room.manualLayout);
  assert.equal(original.leftWidth, 35);
  await layout.toggleLayout();
  await layout.openNoteOrCanvasInLeftPane('Study/Earlier.md');
  await layout.snapshot(room);
  await layout.activateClassroom(other.id);
  await assert.rejects(layout.restoreLayout(other.id), /No saved layout/);
  await layout.activateClassroom(room.id);
  assert.equal(workspace.rootSplit.children.length, 1);
  await layout.activateClassroom(room.id, { reset: true });
  assert.deepEqual(workspace.rootSplit.children.map(g => g.size), [50, 50]);
  assert.deepEqual(room.manualLayout, original);
  delete room.manualLayout.mode;
  await layout.toggleLayout();
  await layout.restoreLayout(room.id);
  assert.deepEqual(workspace.rootSplit.children.map(g => g.size), [35, 65]);
  assert.equal(workspace.activeLeaf.state.file, 'Book.pdf');
  assert.equal(room.savedLayout.activeLeftFile, 'Notes/Ideas.md');
  assert.deepEqual(room.savedLayout.leftFiles, original.leftFiles);
  assert.equal(room.manualLayout.mode, undefined);
});

test('full pane manual restore preserves interleaved tab order and selection', async () => {
  const { layout, workspace } = fixture();
  await layout.activateClassroom('learn');
  await layout.toggleLayout();
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  const order = () => layout.rootLeaves().map(l => l.state.file || l.type);
  const original = order();
  await layout.saveLayout('learn');
  await layout.toggleLayout();
  await layout.restoreLayout('learn');
  assert.equal(workspace.rootSplit.children.length, 1);
  assert.deepEqual(order(), original);
  assert.equal(workspace.activeLeaf.state.file, 'Notes/Ideas.md');
});

test('note citations reuse the right book tab at the exact passage and preserve the left note', async () => {
  const { layout, workspace, classrooms } = fixture();
  const room = classrooms[0];
  const url = 'https://livebook.manning.com/book/agents';
  room.websites[0] = { id: 'agents', url, resumeUrl: url + '/chapter-8' };
  await layout.activateClassroom(room.id);
  const [left, right] = workspace.rootSplit.children;
  const note = left.children[left.currentTab];
  const book = right.children.find(l => l.type === VIEW);
  const passage = url + '/chapter-5#10:~:text=Understanding%20reasoning';
  const reader = await layout.openResourceLink(room, layout.webLinkItem(passage, 'Section'));
  assert.equal(reader, book);
  assert.equal(reader.state.url, passage);
  assert.equal(reader.state.resumeUrl, undefined);
  assert.equal(reader.state.original, true);
  assert.equal(left.children[left.currentTab], note);
  assert.equal(note.state.file, 'Study/Latest.md');
});

test('a resource link in full mode restores the split and keeps the note selected on the left', async () => {
  const { layout, workspace, classrooms } = fixture();
  await layout.activateClassroom('learn');
  const note = await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  await layout.toggleLayout();
  const reader = await layout.openResourceLink(classrooms[0], layout.webLinkItem('https://example.org/article', 'Article'));
  const [left, right] = workspace.rootSplit.children;
  assert.equal(left.children[left.currentTab], note);
  assert.equal(reader.parent, right);
  assert.equal(reader.state.url, 'https://example.org/article');
});

test('resource links preserve timestamp seeking and skip note, email and sign-in links', () => {
  const { layout } = fixture();
  const item = layout.webLinkItem('https://example.com/video#shakthi-t=42', 'Video');
  assert.equal(item.seekTo, 42);
  assert.equal(item.url, 'https://example.com/video');
  for (const href of ['Chapter.md', '#heading', 'mailto:study@example.org', 'https://example.org/?token=abc']) {
    assert.equal(layout.webLinkItem(href), null);
  }
});

test('chapter citations reuse unmanaged readers across browser preferences and respect the live book', async () => {
  const { layout, workspace, classrooms } = fixture();
  const room = classrooms[0];
  await layout.activateClassroom(room.id);
  const right = workspace.rootSplit.children[1];
  const tab = right.children[0];
  const root = 'https://livebook.manning.com/book/agents/';
  tab.type = 'webviewer';
  tab.state = { url: root + 'chapter-1' };
  const follow = href => layout.openResourceLink(room, layout.webLinkItem(href, 'Link'));
  const count = right.children.length;
  assert.equal(await follow(root + 'chapter-5#13:~:text=Planning'), tab);
  assert.equal(tab.state.browser, 'native');
  assert.equal(tab.state.url, root + 'chapter-5#13:~:text=Planning');
  assert.equal(right.children.length, count);
  tab.view = { currentUrl: () => 'https://livebook.manning.com/book/another/chapter-2' };
  assert.notEqual(await follow(root + 'chapter-6'), tab);
  assert.equal(right.children.length, count + 1);
});

test('O’Reilly links reuse the matching book by identifier without merging other books', async () => {
  const { layout, workspace, classrooms } = fixture();
  await layout.activateClassroom('learn');
  const tab = workspace.rootSplit.children[1].children[0];
  const root = 'https://learning.oreilly.com/library/view/';
  tab.state = { url: root + 'first/123/ch01.html' };
  const follow = path => layout.openResourceLink(classrooms[0], layout.webLinkItem(root + path, 'Link'));
  assert.equal(await follow('updated-title/123/ch02.html#fig2'), tab);
  assert.equal(tab.state.url, root + 'updated-title/123/ch02.html#fig2');
  assert.equal(tab.state.browser, 'shakthi');
  assert.notEqual(await follow('first/456/ch01.html'), tab);
});

test('Normal preserves duplicate notes, sizes and focus independently by classroom', async () => {
  const { layout, workspace, files, classrooms } = fixture();
  await layout.activateClassroom('draw');
  await layout.toggleLayout('normal');
  const first = layout.rootLeaves()[0];
  const other = workspace.createLeafBySplit(first, 'vertical');
  await other.openFile(files.get('Notes/Ideas.md'));
  first.parent.setDimension(37);
  other.parent.setDimension(63);
  layout.arrange(classrooms[1]);
  assert.equal(workspace.rootSplit.children.length, 2);
  await layout.toggleLayout('full');
  assert.equal(workspace.rootSplit.children.length, 1);
  await layout.toggleLayout('split');
  await layout.activateClassroom('learn');
  await layout.toggleLayout('normal');
  await layout.activateClassroom('draw');
  await layout.toggleLayout('normal');
  assert.deepEqual(workspace.rootSplit.children.map(g => g.size), [37, 63]);
  assert.equal(workspace.activeLeaf.parent, workspace.rootSplit.children[1]);
  assert.deepEqual(layout.rootLeaves().map(l => l.state.file), ['Notes/Ideas.md', 'Draw.canvas', 'Notes/Ideas.md']);
  await layout.activateClassroom('learn');
  assert.equal(classrooms[0].savedLayout.mode, 'normal');
  assert.equal(classrooms[0].savedLayout.rightItems.length, 2);
  await layout.activateClassroom('draw');
  assert.equal(workspace.rootSplit.children.length, 2);
});

test('manual Normal restore drops missing files without shifting the remaining tab references', async () => {
  const { layout, workspace, files } = fixture();
  await layout.activateClassroom('draw');
  await layout.toggleLayout('normal');
  const right = workspace.createLeafBySplit(layout.rootLeaves()[0], 'vertical');
  await right.openFile(files.get('Study/Latest.md'));
  await layout.saveLayout('draw');
  await layout.toggleLayout('full');
  files.delete('Notes/Ideas.md');
  await layout.restoreLayout('draw');
  assert.equal(layout.activeClassroom().savedLayout.mode, 'normal');
  assert.deepEqual(layout.rootLeaves().map(leaf => leaf.state.file), ['Draw.canvas', 'Study/Latest.md']);
  assert.equal(workspace.activeLeaf.state.file, 'Study/Latest.md');
});

test('activateBook swaps full left and right tab sets per book and auto-snapshots each book view', async () => {
  const { layout, workspace, classrooms, files } = fixture();
  const room = classrooms[0];
  const ziplineSite = {
    id: 'zipline',
    title: 'Approaches To Streaming Features',
    url: 'https://www.zipline.ai/blog/approaches-to-streaming-features',
    resumeUrl: 'https://www.zipline.ai/blog/approaches-to-streaming-features#pitc',
  };
  room.websites.push(ziplineSite);
  for (const [p, mtime] of [
    ['📚 Book Notes/Zipline/zipline_streaming_feature_notes.md', 10],
    ['📚 Book Notes/Book/book_chapter_1.md', 20],
  ]) {
    files.set(p, { path: p, basename: p.split('/').pop().slice(0, -3), stat: { mtime } });
  }
  const bookA = {
    key: 'web:https://www.zipline.ai/blog/approaches-to-streaming-features',
    url: ziplineSite.url,
    value: ziplineSite,
    files: [files.get('📚 Book Notes/Zipline/zipline_streaming_feature_notes.md')],
    extras: [],
  };
  const bookB = {
    key: 'pdf:Book.pdf',
    pdf: 'Book.pdf',
    value: 'Book.pdf',
    files: [files.get('📚 Book Notes/Book/book_chapter_1.md')],
    extras: [],
  };

  await layout.activateClassroom(room.id);
  await layout.activateBook(room.id, bookA);
  assert.equal(room.activeBookKey, bookA.key);
  let [left, right] = workspace.rootSplit.children;
  assert.deepEqual(left.children.map(l => l.state.file), ['📚 Book Notes/Zipline/zipline_streaming_feature_notes.md']);
  assert.equal(right.children.length, 1);
  assert.equal(right.children[0].state.id, 'zipline');

  // Open an extra topic note while studying Book A
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  await layout.snapshot(room);
  assert.deepEqual(room.bookLayouts[bookA.key].savedLayout.leftFiles, [
    '📚 Book Notes/Zipline/zipline_streaming_feature_notes.md',
    'Notes/Ideas.md',
  ]);

  // Switch to Book B: replaces left and right tabs with Book B's view
  await layout.activateBook(room.id, bookB);
  assert.equal(room.activeBookKey, bookB.key);
  [left, right] = workspace.rootSplit.children;
  assert.deepEqual(left.children.map(l => l.state.file), ['📚 Book Notes/Book/book_chapter_1.md']);
  assert.equal(right.children.length, 1);
  assert.equal(right.children[0].state.file, 'Book.pdf');
  assert.equal(right.children[0].state.page, 8);

  // Advance Book B PDF to page 22 and switch back to Book A
  right.children[0].state.page = 22;
  await layout.activateBook(room.id, bookA);
  [left, right] = workspace.rootSplit.children;
  assert.deepEqual(left.children.map(l => l.state.file), [
    '📚 Book Notes/Zipline/zipline_streaming_feature_notes.md',
    'Notes/Ideas.md',
  ]);
  assert.equal(left.children[left.currentTab].state.file, 'Notes/Ideas.md');
  assert.equal(right.children[0].state.id, 'zipline');

  // Switching back to Book B resumes live PDF progress (page 22)
  await layout.activateBook(room.id, bookB);
  [, right] = workspace.rootSplit.children;
  assert.equal(right.children[0].state.page, 22);
});

test('saveBookLayout checkpoints note and reader location while normal clicks use live progress until restoreBookLayout', async () => {
  const { layout, workspace, classrooms, files } = fixture();
  const room = classrooms[0];
  files.set('📚 Book Notes/Book/ch1.md', { path: '📚 Book Notes/Book/ch1.md', basename: 'ch1', stat: { mtime: 5 } });
  files.set('📚 Book Notes/Book/ch2.md', { path: '📚 Book Notes/Book/ch2.md', basename: 'ch2', stat: { mtime: 6 } });
  const pdfBook = {
    key: 'pdf:Book.pdf',
    pdf: 'Book.pdf',
    value: 'Book.pdf',
    files: [files.get('📚 Book Notes/Book/ch1.md')],
    extras: [],
  };

  await layout.activateClassroom(room.id);
  await layout.activateBook(room.id, pdfBook);
  let [left, right] = workspace.rootSplit.children;
  right.children[0].state.page = 14;
  await layout.saveBookLayout(room.id, pdfBook.key);
  assert.equal(room.bookLayouts[pdfBook.key].pinnedNote, '📚 Book Notes/Book/ch1.md');
  assert.equal(room.bookLayouts[pdfBook.key].manualLayout.rightItems[0].page, 14);

  // Later: open ch2.md and scroll PDF to page 30
  await layout.openNoteOrCanvasInLeftPane('📚 Book Notes/Book/ch2.md');
  right.children[0].state.page = 30;
  await layout.snapshot(room);

  // Re-clicking the book keeps live progress (page 30 + ch2.md)
  await layout.activateBook(room.id, pdfBook);
  [left, right] = workspace.rootSplit.children;
  assert.equal(right.children[0].state.page, 30);
  assert.equal(left.children[left.currentTab].state.file, '📚 Book Notes/Book/ch2.md');

  // Explicitly restoring the saved book view jumps back to checkpoint (page 14 + ch1.md only)
  await layout.restoreBookLayout(room.id, pdfBook.key);
  [left, right] = workspace.rootSplit.children;
  assert.equal(right.children[0].state.page, 14);
  assert.deepEqual(left.children.map(l => l.state.file), ['📚 Book Notes/Book/ch1.md']);
});

test('per-book views preserve Normal freeform pane trees across book switches and manual restore', async () => {
  const { layout, workspace, classrooms, files } = fixture();
  const room = classrooms[0];
  const ziplineSite = { id: 'zipline', title: 'Streaming', url: 'https://www.zipline.ai/blog/streaming' };
  room.websites.push(ziplineSite);
  files.set('📚 Book Notes/Zipline/z.md', { path: '📚 Book Notes/Zipline/z.md', basename: 'z', stat: { mtime: 10 } });
  files.set('📚 Book Notes/Book/b.md', { path: '📚 Book Notes/Book/b.md', basename: 'b', stat: { mtime: 20 } });
  const bookA = { key: 'web:https://www.zipline.ai/blog/streaming', url: ziplineSite.url, value: ziplineSite, files: [files.get('📚 Book Notes/Zipline/z.md')], extras: [] };
  const bookB = { key: 'pdf:Book.pdf', pdf: 'Book.pdf', value: 'Book.pdf', files: [files.get('📚 Book Notes/Book/b.md')], extras: [] };

  await layout.activateClassroom(room.id);
  await layout.activateBook(room.id, bookB);
  await layout.toggleLayout('normal');
  const first = layout.rootLeaves()[0];
  const extra = workspace.createLeafBySplit(first, 'vertical');
  await extra.openFile(files.get('Notes/Ideas.md'));
  first.parent.setDimension(33);
  extra.parent.setDimension(67);
  await layout.saveBookLayout(room.id, bookB.key);
  assert.equal(room.bookLayouts[bookB.key].manualLayout.mode, 'normal');
  assert.ok(room.bookLayouts[bookB.key].manualLayout.tree);

  // Switch to Book A (split mode) and then back to Book B (restores Book B's Normal mode tree)
  await layout.activateBook(room.id, bookA);
  assert.equal(room.savedLayout.mode, 'split');
  await layout.activateBook(room.id, bookB);
  assert.equal(room.savedLayout.mode, 'normal');
  assert.deepEqual(layout.rootLeaves().map(l => l.state.file || l.type), ['📚 Book Notes/Book/b.md', 'Notes/Ideas.md', 'Book.pdf']);
});
