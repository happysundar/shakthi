const { test } = require('node:test');
const assert = require('node:assert/strict');
const { extractBookmarks, bookmarksFor, cachedBookmarks, attachNotes } = require('../src/lib/pdf-outline');

test('nested bookmarks resolve named destinations, references and zero-based page indices', async () => {
  const ref = { num: 105, gen: 0 };
  let calls = 0;
  const roots = await extractBookmarks({
    numPages: 25,
    getOutline: () => [
      { title: 'Cover', dest: [0] },
      { title: 'Part', items: [{ title: 'Start', dest: 'chapter' }, { title: 'Same page', dest: [ref] }] },
      { title: 'Invalid', dest: [25] },
      { title: 'External', url: 'https://example.org/' },
      { title: 'Broken', dest: 'missing', items: [{ title: 'End', dest: [24] }] },
    ],
    getDestination: name => { if (name === 'chapter') return [ref]; throw Error('broken'); },
    getPageIndex: value => { calls++; assert.equal(value, ref); return 7; },
  });
  assert.equal(calls, 1);
  assert.deepEqual(roots.map(row => row.page), [1, null, null]);
  assert.deepEqual(roots[1].children.map(row => row.page), [8, 8]);
  assert.equal(roots[2].children[0].page, 25);
});

test('bookmark cache coalesces reads, closes PDF.js and invalidates on replacement', async () => {
  const file = { stat: { mtime: 50, size: 90 } };
  let reads = 0, closes = 0;
  const vault = { getAbstractFileByPath: () => file, readBinary: () => { reads++; return new ArrayBuffer(5); } };
  const load = () => ({ getDocument: () => ({
    promise: Promise.resolve({ getOutline: () => null }), destroy: () => closes++,
  }) });
  const run = () => bookmarksFor(vault, 'Book.pdf', load);
  await Promise.all([run(), run()]);
  assert.deepEqual(await run(), []);
  assert.deepEqual(cachedBookmarks(vault, "Book.pdf"), []);
  assert.equal(reads, 1);
  file.stat.mtime++;
  assert.equal(cachedBookmarks(vault, "Book.pdf"), undefined);
  await run();
  assert.equal(reads, 2);
  assert.equal(closes, 2);
});

test('failed PDF opens release resources and can be retried', async () => {
  const file = {};
  const vault = { getAbstractFileByPath: () => file, readBinary: () => new ArrayBuffer(1) };
  let closes = 0;
  const load = () => ({ getDocument: () => ({
    promise: Promise.reject(Error('password required')), destroy: () => closes++,
  }) });
  for (let i = 0; i < 2; i++) await assert.rejects(bookmarksFor(vault, 'Book.pdf', load), /password/);
  assert.equal(closes, 2);
});

test('match notes only for one exact PDF page, one bookmark and one note', () => {
  const roots = [1, 2, 2, 3, 4].map(page => ({ page, children: [] }));
  const book = { pdf: 'Library/Book.pdf', files: [
    ['Book#page=1'], ['Book#page=2'], ['Book#page=3'], ['Book#page=3'],
    ['Other#page=4'], ['Book#page=1', 'Book#page=4'],
  ].map((links, i) => ({ path: i + '.md', links: links.map(link => ({ link })) })) };
  const matches = attachNotes(book, roots, { getFileCache: file => file,
    getFirstLinkpathDest: name => ({ path: 'Library/' + name + '.pdf' }) });
  assert.equal(matches.get(roots[0]), book.files[0]);
  assert.deepEqual([...matches.values()].filter(Boolean), [book.files[0]]);
});
