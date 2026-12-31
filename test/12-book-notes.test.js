const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { BookNotes, ROOT, sourceInfo } = require('../src/lib/book-notes');
const load = Module._load;
try {
  Module._load = function (name, ...args) {
    return name === 'obsidian' ? { ItemView: class {} } : load.call(this, name, ...args);
  };
  require('../src/lib/webview');
} finally { Module._load = load; }

function fixture() {
  const files = new Map();
  const opened = [];
  const room = { id: 'room', folderPaths: [], pdfStates: {} };
  function add(path, props) {
    assert.ok(!files.has(path), 'do not overwrite ' + path);
    const name = path.split('/').pop();
    const file = { path, name, basename: name.replace(/\.md$/, ''), ...props };
    files.set(path, file);
    files.get(path.slice(0, path.lastIndexOf('/')))?.children.push(file);
    return file;
  }
  const vault = {
    getAbstractFileByPath: path => files.get(path),
    createFolder: path => add(path, { children: [] }),
    create: (path, text) => add(path, { text }),
    getMarkdownFiles: () => [...files.values()].filter(file => file.path.endsWith('.md')),
    cachedRead: file => file.text,
    process(file, update) { file.text = update(file.text); },
  };
  const plugin = {
    app: { vault }, explorer: { refresh() {} },
    store: { data: {}, getClassroom: () => room, save() {} },
    layout: { openNoteOrCanvasInLeftPane: path => opened.push(path) },
  };
  return { plugin, vault, room, files, opened, notes: new BookNotes(plugin) };
}

test('a chapter can create its book, preserve the source and reopen without losing notes', async () => {
  const { notes, room, files, opened } = fixture();
  const book = 'https://learning.oreilly.com/library/view/context/123/';
  const source = { url: book + 'ch01.html#section', resumeUrl: book + 'ch02.html', title: 'Chapter 1 | Context' };
  await notes.open(room, source, 'Context', 'Chapter 2: Memory');
  const folder = ROOT + '/Context';
  const note = files.get(folder + '/Chapter 2 Memory.md');
  assert.ok(note.text.includes(source.resumeUrl));
  assert.match(note.text, /created: \d{4}-\d\d-\d\d/);
  assert.ok(note.text.includes(`[[${folder}/index|Index]]`));
  note.text += 'My notes';
  const next = { title: 'Another title', url: book + 'ch03.html' };
  await Promise.all([notes.open(room, next, 'Other', 'Chapter 3'), notes.open(room, source, null, 'Chapter 2: Memory')]);
  await notes.open(room, source);
  assert.deepEqual(room.folderPaths, [folder]);
  const index = files.get(folder + '/index.md');
  assert.ok(index.text.includes(`<${book}>`));
  assert.ok(index.text.includes(`<${source.url}>`));
  assert.equal(index.text.split('|Chapter 2 Memory]]').length, 2);
  assert.ok(index.text.includes('|Chapter 3]]'));
  assert.equal(opened.at(-1), index.path);
  assert.ok(note.text.endsWith('My notes'));
});

test('legacy indexes and their contents survive; existing notes and PDF pages are linked', async () => {
  const { vault, room, notes, files } = fixture();
  const pdf = 'Library/Database.pdf';
  room.pdfStates[pdf] = { page: 17 };
  const dir = ROOT + '/Database';
  vault.createFolder(ROOT);
  vault.createFolder(dir);
  const index = vault.create(dir + '/index.md.md', 'My cover\n\n![[cover.png]]');
  vault.create(dir + '/Old chapter.md', 'existing');
  await notes.open(room, pdf, 'Database', 'New chapter');
  assert.ok(index.text.startsWith('My cover\n\n![[cover.png]]'));
  assert.ok(index.text.includes(`[[${pdf}|Open PDF]]`));
  assert.ok(index.text.includes('|Old chapter]]'));
  assert.ok(files.get(dir + '/New chapter.md').text.includes('#page=17'));
  assert.ok(!files.has(dir + '/index.md'));
});

test('index-first setup groups site pages and preserves later user sections', async () => {
  const { notes, room, files } = fixture();
  await notes.open(room, { url: 'https://example.org/intro' }, 'Tutorial');
  const index = files.get(ROOT + '/Tutorial/index.md');
  index.text += '## My comments\n\nKeep this text.';
  await notes.open(room, { url: 'https://example.org/advanced' }, null, 'Part 2');
  assert.match(index.text, /## Notes\n\n- \[\[.*Part 2\]\]\n\n## My comments\n\nKeep this text\.$/);
  assert.equal(room.folderPaths.length, 1);
});

test('playlist videos share a book; unrelated playlists and books do not', () => {
  const key = url => sourceInfo({ url }).key;
  assert.equal(key('https://youtu.be/one?list=abc'), key('https://www.youtube.com/watch?v=two&list=abc'));
  assert.notEqual(key('https://youtu.be/one?list=abc'), key('https://youtu.be/one?list=def'));
  assert.equal(key('https://livebook.manning.com/book/abc/chapter-1'), key('https://livebook.manning.com/book/abc/chapter-2'));
  assert.notEqual(key('https://livebook.manning.com/book/def'), key('https://livebook.manning.com/book/abc'));
  assert.notEqual(
    key('https://www.zipline.ai/blog/approaches-to-streaming-features'),
    key('https://www.zipline.ai/blog/backfill-engine'),
  );
});

test('legacy origin chapterDirs still resolve for a single domain book while separate articles stay distinct', async () => {
  const { notes, room, vault } = fixture();
  const folder = ROOT + '/Zipline';
  vault.createFolder(ROOT);
  vault.createFolder(folder);
  room.chapterDirs = { 'web:https://www.zipline.ai/': folder };
  const article1 = { id: 'z1', url: 'https://www.zipline.ai/blog/approaches-to-streaming-features', title: 'Streaming' };
  room.websites = [article1];
  assert.equal(notes.folder(sourceInfo(article1), room), folder);
  const article2 = { id: 'z2', url: 'https://www.zipline.ai/blog/backfill-engine', title: 'Backfill' };
  room.websites = [article1, article2];
  assert.equal(notes.folder(sourceInfo(article2), room), null);
});

test('a new PDF note links to the open page, not the last autosave', async () => {
  const { plugin, notes, room, files } = fixture();
  const path = 'Library/Databases.pdf';
  room.pdfStates[path] = { page: 8 };
  plugin.app.workspace = { activeLeaf: { view: { file: { path } } } };
  plugin.memory = { capturePdfLeafState: () => ({ page: 27 }) };
  await notes.open(room, path, 'Databases', 'Queries');
  assert.ok(files.get(ROOT + '/Databases/Queries.md').text.includes('#page=27'));
});

test('the active playlist video supplies the timestamp while the index keeps the playlist', async () => {
  const { plugin, notes, room, files } = fixture();
  const url = 'https://www.youtube.com/playlist?list=lesson';
  const video = 'https://www.youtube.com/watch?v=b&list=lesson';
  const view = { getViewType: () => 'webviewer', ready: true, currentUrl: () => video };
  plugin.app.workspace = { activeLeaf: { view } };
  plugin.webviewManager = { readerFor: v => v };
  plugin.memory = { webReference: v => `[Lesson 2](<${v.currentUrl()}&t=92>)` };
  await notes.open(room, { url }, 'Course', 'Lesson 2');
  assert.ok(files.get(ROOT + '/Course/Lesson 2.md').text.includes(video + '&t=92'));
  assert.ok(files.get(ROOT + '/Course/index.md').text.includes(`<${url}>`));
});

test('date tracking writes once per day and only to opted-in notes', async () => {
  const { plugin, notes } = fixture();
  const file = { path: ROOT + '/Course/Chapter.md' };
  const frontmatter = {};
  let writes = 0;
  plugin.app.metadataCache = { getFileCache: () => ({ frontmatter }) };
  plugin.app.fileManager = { processFrontMatter(f, update) { writes++; update(frontmatter); } };
  await notes.recordEdit(file);
  assert.equal(writes, 0);
  frontmatter['shakthi-note'] = true;
  await Promise.all([notes.recordEdit(file), notes.recordEdit(file)]);
  assert.equal(writes, 1);
  assert.equal(frontmatter['study-dates'].length, 1);
});

test('index preview lists clickable notes without creating a file until saved', async () => {
  const { renderIndex, findIndex } = require('../src/lib/book-index');
  const { plugin, notes, room, vault, files, opened } = fixture();
  const folder = ROOT + '/Agents';
  vault.createFolder(ROOT);
  vault.createFolder(folder);
  const note = vault.create(folder + '/Chapter 5.md', 'Planning');
  const book = { label: 'Agents', folder, files: [note] };
  const controls = [];
  let save;
  plugin.bookNotes = notes;
  renderIndex({ createEl(tag, opts) { opts.dataset = {}; controls.push(opts); return opts; } }, {
    book, explorer: { plugin, run: fn => fn() },
    action(parent, key, icon, label, click) { assert.equal(label, 'Save as Markdown'); save = click; },
    openIndex: () => notes.open(room, 'Agents.pdf', 'Agents'),
  });
  assert.equal(findIndex(plugin, book), null);
  assert.equal(files.size, 3);
  await controls.find(c => c.text === note.basename).onclick();
  assert.deepEqual(opened, [note.path]);
  await save();
  const index = findIndex(plugin, book);
  assert.ok(index.text.includes('|Chapter 5]]'));
  assert.equal(findIndex(plugin, { label: 'Agents' }), index);
  assert.equal(findIndex(plugin, { label: 'Agents', folder: ROOT + '/Other' }), null);
});
