const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PathFilter, ShakthiStore, DEFAULT_DATA } = require('../src/lib/store');

test('folder contents and pinned files include ancestors without matching siblings', () => {
  const filter = new PathFilter(['Books/Algorithms'], ['Work/Notes/file.md']);
  for (const path of ['/', 'Books', 'Books/Algorithms/x.md', 'Work', 'Work/Notes', 'Work/Notes/file.md']) {
    assert.equal(filter.isVisible(path), true, path);
  }
  for (const path of ['Books/Algorithms II', 'Work/Notes/other.md', 'Work/Notes/file.md/child']) {
    assert.equal(filter.isVisible(path), false, path);
  }
});

test('first load merges legacy folders into classrooms and persists once', async () => {
  let data;
  let reads = 0;
  const plugin = {
    loadData: async () => data,
    saveData: async value => { data = value; },
    app: { vault: { adapter: {
      exists: async () => true,
      read: async () => {
        reads++;
        return JSON.stringify({
          presets: [{ id: 'old', name: 'Algorithms', folderPaths: ['Work'], pinned: true }],
          activeModeId: 'old',
        });
      },
    } } },
  };
  const store = new ShakthiStore(plugin);
  await store.load();
  assert.equal(data.classrooms.length, 1);
  assert.deepEqual(store.getClassroom('old').folderPaths, ['Work']);
  assert.equal(data.activeClassroomId, 'old');
  await store.load();
  assert.equal(reads, 1);
});

test('external updates preserve local study records and keep higher totals', () => {
  const store = new ShakthiStore({});
  store.data.studyStats = { today: { old: 12, shared: 20 } };
  store.mergeExternalData({ classrooms: [], studyStats: { today: { new: 8, shared: 10 } } });
  assert.deepEqual(store.data.studyStats, { today: { old: 12, shared: 20, new: 8 } });
  assert.deepEqual(store.data.classrooms, []);
});

test('login domains match the host or a subdomain on a label boundary', () => {
  const store = new ShakthiStore({});
  assert.equal(store.getSiteLoginForUrl('https://learning.oreilly.com/home').id, 'oreilly');
  assert.equal(store.getSiteLoginForUrl('https://oreilly.com.evil.example'), null);
  assert.equal(store.getSiteLoginForUrl('invalid'), null);
});

test('upgrades original Sync keys without replacing existing classrooms or progress', async () => {
  const original = { bundles: [{ id: 'old', name: 'Book', pdfStates: { book: { page: 8 } } }],
    activeBundleId: 'old', lastBundleId: 'old' };
  const store = new ShakthiStore({ loadData: async () => original });
  const data = await store.load();
  assert.equal(store.getClassroom(data.activeClassroomId).pdfStates.book.page, 8);
  assert.equal(data.lastClassroomId, 'old');
  assert.equal(data.classrooms.length, 1);
  assert.equal('bundles' in data, false);
  assert.equal(store.mergeExternalData({ ...original, classrooms: [] }).classrooms.length, 0);
});

test('mergeExternalData merges per-book savedLayout, manualLayout, and normalLayout by updatedAt', () => {
  const store = new ShakthiStore({});
  const bookKey = 'web:https://www.zipline.ai/blog/approaches-to-streaming-features';
  store.data.classrooms = [{
    id: 'room1',
    name: 'Feature Store Topics',
    activeBookKey: bookKey,
    bookLayouts: {
      [bookKey]: {
        pinnedNote: '📚 Book Notes/Zipline/local.md',
        savedLayout: { mode: 'split', leftFiles: ['local.md'], updatedAt: 200 },
        manualLayout: { mode: 'split', leftFiles: ['old-manual.md'], updatedAt: 100 },
        normalLayout: { mode: 'normal', leftFiles: ['local-normal.md'], updatedAt: 300 },
      },
    },
  }];
  store.mergeExternalData({
    classrooms: [{
      id: 'room1',
      name: 'Feature Store Topics',
      activeBookKey: bookKey,
      bookLayouts: {
        [bookKey]: {
          pinnedNote: '📚 Book Notes/Zipline/remote.md',
          savedLayout: { mode: 'split', leftFiles: ['remote-stale.md'], updatedAt: 150 },
          manualLayout: { mode: 'split', leftFiles: ['new-manual.md'], updatedAt: 250 },
          normalLayout: { mode: 'normal', leftFiles: ['remote-normal.md'], updatedAt: 120 },
        },
      },
    }],
  });
  const merged = store.getClassroom('room1').bookLayouts[bookKey];
  assert.deepEqual(merged.savedLayout.leftFiles, ['local.md']);
  assert.deepEqual(merged.manualLayout.leftFiles, ['new-manual.md']);
  assert.deepEqual(merged.normalLayout.leftFiles, ['local-normal.md']);
});
