const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const orig = Module._load;
let formatBlockquote, installReferences, BookNotes, captureFigureBytes, ExplorerManager;
try {
  Module._load = function (id, ...args) {
    if (id === 'obsidian') {
      return {
        ItemView: class {},
        Notice: class {},
        FuzzySuggestModal: class {},
        Menu: class {},
        Modal: class {},
        Setting: class {},
        setIcon() {},
      };
    }
    return orig.call(this, id, ...args);
  };
  ({ formatBlockquote, installReferences } = require('../src/lib/references'));
  ({ BookNotes } = require('../src/lib/book-notes'));
  ({ captureFigureBytes } = require('../src/lib/image-copy'));
  ({ ExplorerManager } = require('../src/lib/explorer'));
} finally {
  Module._load = orig;
}

test('formatBlockquote formats multiline text and citation link', () => {
  assert.equal(formatBlockquote('Line one\nLine two', '[Ch 4](<https://example.org/ch4>)'),
    '\n> Line one\n> Line two\n> — [Ch 4](<https://example.org/ch4>)\n\n');
  assert.equal(formatBlockquote('   ', '[Ch 4](<https://example.org>)'), '');
});

test('quoteSelection and insertFigure append directly to the active left study note', async () => {
  const edits = [];
  const leftView = {
    file: { path: 'Notes/Ch4.md', basename: 'Ch4' },
    editor: { getCursor: () => 'pos', replaceRange: (text, pos) => edits.push([text, pos]) },
    containerEl: { isConnected: true, getClientRects: () => [1] },
  };
  const plugin = {
    app: { workspace: { onLayoutReady() {}, on() {}, getLeavesOfType: () => [{ view: leftView }] } },
    memory: {
      leftEditor: () => leftView,
      webReference: async () => '[Book · Ch 4](<https://livebook.manning.com/book/x/chapter-4>)',
      writeVideoImage: async (file, bytes) => {
        assert.ok(Buffer.isBuffer(bytes));
        return 'images/fig-1.png';
      },
    },
    register() {},
    registerEvent() {},
    addCommand() {},
    run: fn => fn(),
  };
  installReferences(plugin);

  await plugin.quoteSelection({ wv: {} }, 'Agents coordinate execution.');
  assert.match(edits[0][0], /> Agents coordinate execution\.\n> — \[Book · Ch 4\]/);

  const fakePng = 'data:image/png;base64,iVBORw0KGgo=';
  await plugin.insertFigure({ executeJavaScript: async () => fakePng }, { left: 0, top: 0, width: 100, height: 80 });
  assert.equal(edits[1][0], '\n![[images/fig-1.png|450]]\n');

  await plugin.insertFigure({ executeJavaScript: async () => fakePng }, {
    left: 0, top: 0, width: 100, height: 80,
    caption: 'Figure 4.4 · Step 2: Sequential flow: a straight line',
  });
  assert.equal(edits[2][0], '\n![[images/fig-1.png|450]]\n*Figure 4.4 · Step 2: Sequential flow: a straight line*\n');

  const bytes = await captureFigureBytes({ executeJavaScript: async () => fakePng }, { left: 0, top: 0, width: 10, height: 10 });
  assert.ok(bytes.length > 0);
});

test('BookNotes suggests chapter titles from URLs/titles and matches existing chapter files', () => {
  const notes = new BookNotes({
    store: { data: { bookFolders: {} } },
    app: {
      vault: {
        getAbstractFileByPath: () => ({
          children: [
            { name: 'index.md', path: '📚 Book Notes/AI Agents/index.md' },
            { name: 'Chapter 4 - Multi-Agent Systems.md', basename: 'Chapter 4 - Multi-Agent Systems', path: '📚 Book Notes/AI Agents/Chapter 4 - Multi-Agent Systems.md' },
          ],
        }),
      },
    },
  });

  const title = notes.suggestedChapterTitle(
    'https://livebook.manning.com/book/ai-agents/chapter-4#41',
    '4 Architecting multi-agent systems · AI Agents in Action · Manning',
    'AI Agents in Action',
  );
  assert.equal(title, 'Chapter 4 Architecting multi-agent systems');

  const match = notes.matchChapterNote('📚 Book Notes/AI Agents', title, 'https://livebook.manning.com/book/ai-agents/chapter-4');
  assert.equal(match?.basename, 'Chapter 4 - Multi-Agent Systems');

  const miss = notes.matchChapterNote('📚 Book Notes/AI Agents', 'Chapter 5 Planning', 'https://livebook.manning.com/book/ai-agents/chapter-5');
  assert.equal(miss, null);
});

test('reorderClassroomTo and reorderMaterial update order and persist', async () => {
  let saves = 0;
  const r1 = { id: 'a', name: 'A', websites: ['w1', 'w2', 'w3'] };
  const r2 = { id: 'b', name: 'B', websites: [] };
  const r3 = { id: 'c', name: 'C', websites: [] };
  const explorer = new ExplorerManager({
    app: { workspace: {} },
    store: { data: { classrooms: [r1, r2, r3] }, save: async () => { saves++; } },
  });
  explorer.refresh = () => {};

  await explorer.reorderClassroomTo('c', 'a');
  assert.deepEqual(explorer.plugin.store.data.classrooms.map(r => r.id), ['c', 'a', 'b']);
  assert.equal(saves, 1);

  await explorer.reorderMaterial(r1, 'websites', 2, 0);
  assert.deepEqual(r1.websites, ['w3', 'w1', 'w2']);
  assert.equal(saves, 2);
});

test('resolvePdfLinkClick decodes URL-encoded PDF links with page and offset into right-pane PDF items', () => {
  const Module = require('node:module');
  const orig = Module._load;
  let ShakthiPlugin;
  try {
    Module._load = function (id, ...args) {
      if (id === 'obsidian') {
        return { Plugin: class {}, ItemView: class {}, PluginSettingTab: class {}, Notice: class {}, addIcon() {} };
      }
      return orig.call(this, id, ...args);
    };
    ShakthiPlugin = require('../src/main');
  } finally { Module._load = orig; }

  const pdfFile = { path: 'Things to read/⭐ Building Machine Learning Systems with a Feature Store.pdf', name: '⭐ Building Machine Learning Systems with a Feature Store.pdf' };
  const plugin = Object.create(ShakthiPlugin.prototype);
  plugin.app = {
    workspace: { activeLeaf: { view: { file: { path: 'Notes/Ch6.md' } } } },
    metadataCache: {
      getFirstLinkpathDest: linkpath => linkpath.includes('Building Machine Learning Systems') ? pdfFile : null,
    },
    vault: { getAllLoadedFiles: () => [pdfFile] },
  };

  const anchor = {
    getAttribute: attr => attr === 'href'
      ? '%E2%AD%90%20Building%20Machine%20Learning%20Systems%20with%20a%20Feature%20Store.pdf#page=101&offset=67,529,1.9'
      : null,
  };
  const parsed = plugin.resolvePdfLinkClick(anchor);
  assert.deepEqual(parsed, {
    kind: 'pdf',
    file: pdfFile.path,
    page: 101,
    zoom: 1.9,
    subpath: '#page=101&offset=67,529,1.9',
  });
});

test('syncStoreAuthSessions captures O’Reilly auth cookies and restores them across partitions', async () => {
  const { syncStoreAuthSessions } = require('../src/lib/session-sync');
  const future = Date.now() / 1000 + 86400;
  const vaultCookies = [
    { name: 'orm-jwt', value: 'jwt-123', domain: '.oreilly.com', path: '/', secure: true, httpOnly: false, expirationDate: future },
    { name: 'orm-rt', value: 'rt-456', domain: '.oreilly.com', path: '/', secure: true, httpOnly: false, expirationDate: future },
    { name: '_abck', value: 'akamai-noise', domain: '.oreilly.com', path: '/', secure: true, httpOnly: false, expirationDate: future },
  ];
  const shakthiCookies = [];
  const fakeSessionApi = {
    fromPartition(name) {
      if (name === 'persist:vault-abc') {
        return { cookies: { get: async () => vaultCookies, set: async () => {} } };
      }
      if (name === 'persist:shakthi-learning') {
        return { cookies: { get: async () => shakthiCookies, set: async c => shakthiCookies.push(c) } };
      }
      return null;
    },
  };
  let saved = 0;
  const plugin = {
    app: { appId: 'abc' },
    store: { data: {}, save: async () => { saved++; } },
  };
  const res = await syncStoreAuthSessions(plugin, fakeSessionApi);
  assert.equal(res.saved, true);
  assert.equal(saved, 1);
  assert.equal(plugin.store.data.syncedAuthSessions['oreilly.com'].cookies.length, 2);
  assert.deepEqual(shakthiCookies.map(c => c.name).sort(), ['orm-jwt', 'orm-rt']);

  const { browserFor } = require('../src/lib/browser');
  const oreillyItem = { url: 'https://learning.oreilly.com/library/view/book/123/' };
  assert.equal(browserFor(oreillyItem, {}), 'native');
  assert.equal(browserFor(oreillyItem, plugin.store.data), 'shakthi');
});

test('mergeExternalData preserves newer savedLayout and manualLayout timestamps across machines', () => {
  const { ShakthiStore } = require('../src/lib/store');
  const store = new ShakthiStore({});
  store.data = {
    classrooms: [{
      id: 'c1',
      name: 'Room',
      savedLayout: { leftFiles: ['local.md'], updatedAt: 200 },
      manualLayout: { leftFiles: ['manual-local.md'], updatedAt: 300 },
    }],
  };
  store.mergeExternalData({
    classrooms: [{
      id: 'c1',
      name: 'Room',
      savedLayout: { leftFiles: ['stale-remote.md'], updatedAt: 100 },
      manualLayout: { leftFiles: ['newer-remote.md'], updatedAt: 400 },
    }],
  });
  const room = store.getClassroom('c1');
  assert.deepEqual(room.savedLayout.leftFiles, ['local.md']);
  assert.deepEqual(room.manualLayout.leftFiles, ['newer-remote.md']);
});
