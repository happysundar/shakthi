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
          parent.children.splice(parent.children.indexOf(this), 1);
          if (!parent.children.length) rootSplit.children.splice(rootSplit.children.indexOf(parent), 1);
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

test('manual layout survives autosaves and restores split proportions and selected tabs', async () => {
  const { layout, workspace, classrooms, plugin } = fixture();
  await layout.activateClassroom('learn');
  const room = classrooms[0];
  const [left, right] = workspace.rootSplit.children;
  for (const [group, width] of [[left, 400], [right, 600]]) {
    group.containerEl = { getBoundingClientRect: () => ({ width }), classList: { remove() {} } };
  }
  workspace.setActiveLeaf(right.children[1]);
  await layout.saveLayout('learn');
  assert.equal(room.manualLayout.leftWidth, 40);
  assert.equal(room.manualLayout.activeRightIndex, 1);
  await layout.openNoteOrCanvasInLeftPane('Notes/Ideas.md');
  await layout.snapshot(room);
  assert.equal(room.savedLayout.leftFiles.length, 2);
  assert.equal(room.manualLayout.leftFiles.length, 1);
  plugin.store.save = async () => { throw new Error('Write failed'); };
  await assert.rejects(layout.saveLayout('learn'), /Write failed/);
  assert.equal(room.manualLayout.leftFiles.length, 1);
  plugin.store.save = async () => {};
  await layout.restoreLayout('learn');
  assert.deepEqual(workspace.rootSplit.children.map(group => group.size), [40, 60]);
  assert.equal(workspace.activeLeaf.state.file, 'Book.pdf');
  assert.deepEqual(room.savedLayout.leftFiles, ['Study/Latest.md']);
});

test('manual save rejects an empty workspace or the wrong classroom', async () => {
  const { plugin, layout } = fixture();
  plugin.store.data.activeClassroomId = 'draw';
  await assert.rejects(layout.saveLayout('learn'), /Reopen/);
  await assert.rejects(layout.saveLayout('draw'), /Open a note/);
});

test('repair a bare note pane, reuse tabs and only split notes for comparison', async () => {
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
  assert.equal(root.children[1], comparison.parent);
  assert.equal(root.children[2], browser);
  assert.equal((await layout.openNoteOrCanvasInLeftPane('Study/Latest.md')).parent, notes);
  await layout.exitClassroom();
  await layout.activateClassroom('learn');
  assert.equal(root.children.length, 2);
  assert.equal(root.children[0].children.length, 3);
  assert.equal(root.children[1].children[0].type, VIEW);
});
