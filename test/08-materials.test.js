const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeClassroom } = require('../src/lib/store');
const { editMaterial, excluded, activeMaterials } = require('../src/lib/materials');

test('done and restore stay local to one classroom and survive reload', () => {
  const a = normalizeClassroom({ folderPaths: ['Book'] });
  const b = structuredClone(a);
  editMaterial(a, 'folderPaths', 'Book', 'done');
  const reloaded = normalizeClassroom(JSON.parse(JSON.stringify(a)));
  assert.deepEqual(activeMaterials(reloaded).folderPaths, []);
  assert.equal(excluded(reloaded, 'Book/Chapter.md'), true);
  assert.equal(excluded(b, 'Book/Chapter.md'), false);
  editMaterial(reloaded, 'folderPaths', 'Book', 'restore');
  assert.equal(excluded(reloaded, 'Book/Chapter.md'), false);
});

test('moving a PDF preserves progress and undo restores the old order and destination', () => {
  const a = normalizeClassroom({ pdfPaths: ['a.pdf','b.pdf'], pdfStates: { 'a.pdf': { page: 19 } } });
  const b = normalizeClassroom({ pdfStates: { 'a.pdf': { page: 2 } } });
  const change = editMaterial(a, 'pdfPaths', 'a.pdf', 'move', b);
  assert.equal(excluded(a, 'a.pdf'), true);
  assert.deepEqual(b.pdfPaths, ['a.pdf']);
  assert.equal(b.pdfStates['a.pdf'].page, 19);
  change.undo();
  assert.deepEqual(a.pdfPaths, ['a.pdf','b.pdf']);
  assert.deepEqual(b.pdfPaths, []);
  assert.equal(b.pdfStates['a.pdf'].page, 2);
});

test('copy isolates web progress, rejects duplicates and never deletes the original', () => {
  const site = { id: 'site', url: 'https://example.org', videoTime: 8 };
  const a = normalizeClassroom({ websites: [site] });
  const b = normalizeClassroom({});
  editMaterial(a, 'websites', site, 'copy', b);
  b.websites[0].videoTime = 50;
  assert.equal(a.websites[0].videoTime, 8);
  assert.throws(() => editMaterial(a, 'websites', site, 'move', b), /Already/);
  const change = editMaterial(b, 'websites', site, 'remove');
  assert.equal(excluded(b, site), true);
  assert.equal(a.websites.length, 1);
  change.undo();
  assert.equal(b.websites[0].videoTime, 50);
});

test('deep move of a book carries chapterDirs, supplements, pdfChapters, webOutlines, and topicLinks with full undo', () => {
  const site = { id: 'b1', title: 'Agents', url: 'https://livebook.manning.com/book/agents' };
  const webKey = 'web:https://livebook.manning.com/book/agents';
  const suppPdf = 'Agents.pdf';
  const suppKey = 'pdf:Agents.pdf';
  const a = normalizeClassroom({
    websites: [site],
    pdfPaths: [suppPdf, 'Full.pdf', 'Part1.pdf'],
    pdfStates: { [suppPdf]: { page: 42 }, 'Part1.pdf': { page: 5 } },
    folderPaths: ['📚 Book Notes/Agents'],
    notePaths: ['Topic.md', 'Part1.md'],
    chapterDirs: { [webKey]: '📚 Book Notes/Agents' },
    supplements: { [suppKey]: webKey },
    webOutlines: { [webKey]: [{ title: 'Ch 1', url: 'https://livebook.manning.com/book/agents/ch1', children: [] }] },
    hiddenOutlineEntries: { [webKey]: ['https://livebook.manning.com/book/agents/preface'] },
    pdfChapters: { 'Full.pdf': [{ title: 'One', pdf: 'Part1.pdf', note: 'Part1.md' }] },
    topicLinks: [{ topic: 'Topic.md', book: webKey, chapter: '📚 Book Notes/Agents/Ch1.md' }],
    activeBookKey: webKey,
    bookLayouts: {
      [webKey]: {
        pinnedNote: '📚 Book Notes/Agents/Ch1.md',
        savedLayout: { mode: 'split', leftFiles: ['📚 Book Notes/Agents/Ch1.md'], updatedAt: 10 },
      },
    },
  });
  const b = normalizeClassroom({ name: 'Target' });
  const moveBook = editMaterial(a, 'websites', site, 'move', b);
  assert.deepEqual(a.websites, []);
  assert.equal(b.websites.length, 1);
  assert.deepEqual(b.pdfPaths, [suppPdf]);
  assert.equal(b.pdfStates[suppPdf].page, 42);
  assert.deepEqual(b.folderPaths, ['📚 Book Notes/Agents']);
  assert.equal(b.chapterDirs[webKey], '📚 Book Notes/Agents');
  assert.equal(b.supplements[suppKey], webKey);
  assert.equal(b.webOutlines[webKey].length, 1);
  assert.equal(b.hiddenOutlineEntries[webKey].length, 1);
  assert.equal(b.topicLinks.length, 1);
  assert.equal(b.bookLayouts[webKey].pinnedNote, '📚 Book Notes/Agents/Ch1.md');
  assert.equal(a.bookLayouts, undefined);
  assert.equal(a.activeBookKey, null);
  assert.deepEqual(b.notePaths, ['Topic.md']);
  assert.equal(a.chapterDirs, undefined);
  assert.equal(a.supplements, undefined);
  moveBook.undo();
  assert.equal(a.websites.length, 1);
  assert.equal(a.chapterDirs[webKey], '📚 Book Notes/Agents');
  assert.equal(a.supplements[suppKey], webKey);
  assert.equal(a.bookLayouts[webKey].pinnedNote, '📚 Book Notes/Agents/Ch1.md');
  assert.equal(a.activeBookKey, webKey);
  assert.deepEqual(b.websites, []);
  assert.deepEqual(b.pdfPaths, []);

  const movePdfParent = editMaterial(a, 'pdfPaths', 'Full.pdf', 'move', b);
  assert.deepEqual(b.pdfPaths, ['Full.pdf', 'Part1.pdf']);
  assert.deepEqual(b.notePaths, ['Part1.md']);
  assert.equal(b.pdfChapters['Full.pdf'][0].pdf, 'Part1.pdf');
  movePdfParent.undo();
  assert.deepEqual(a.pdfPaths, [suppPdf, 'Full.pdf', 'Part1.pdf']);
  assert.equal(b.pdfChapters, undefined);
});

test('unpin allows chapter discovery, survives reload and supports undo', () => {
  const path = 'Book/Chapter 6.md';
  const room = normalizeClassroom({ folderPaths: ['Book'], notePaths: [path, 'Other.md'] });
  const change = editMaterial(room, 'notePaths', path, 'unpin');
  const saved = normalizeClassroom(JSON.parse(JSON.stringify(room)));
  assert.deepEqual(activeMaterials(saved).notePaths, ['Other.md']);
  assert.equal(excluded(saved, path), false);
  change.undo();
  assert.deepEqual(room.notePaths, [path, 'Other.md']);
  editMaterial(room, 'notePaths', path, 'remove');
  assert.equal(excluded(room, path), true);
});
