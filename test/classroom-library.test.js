const test = require('node:test');
const assert = require('node:assert/strict');
const { BookNotes, sourceInfo } = require('../src/lib/book-notes');
const { sectionRange } = require('../src/lib/topics');
const { libraryFor } = require('../src/lib/classroom-library');

test('a section includes nested headings and stops before the next peer', () => {
  const editor = {
    getCursor: () => ({ line: 2, ch: 1 }), somethingSelected: () => false,
    getLine: () => 'details', lastLine: () => 9,
  };
  const headings = [2, 3, 2].map((level, i) => ({ level, position: { start: { line: 1 + 2 * i } } }));
  assert.deepEqual(sectionRange(editor, headings), { from: { line: 1, ch: 0 }, to: { line: 4, ch: 7 } });
  assert.throws(() => sectionRange(editor, []), /Select text/);
});

test('a classroom links a folder and supplements without changing other classrooms or moving files', async () => {
  const site = { title: 'Book', url: 'https://livebook.manning.com/book/agents' };
  const pdf = 'Book.pdf';
  const room = { websites: [site], pdfPaths: [pdf], notePaths: ['Topic.md'], folderPaths: ['Existing'] };
  const chapter = { path: 'Existing/Chapter.md', name: 'Chapter.md' };
  const plugin = {
    app: { vault: { getAbstractFileByPath: path => path === 'Existing' ? { children: [chapter, { path: 'Existing/media', children: [{ path: 'Existing/media/clip.mp4' }] }] } : null },
      metadataCache: { getFileCache: () => ({ embeds: [{ link: 'Topic' }] }),
        getFirstLinkpathDest: () => ({ path: 'Topic.md' }) } },
    getActiveClassroom: () => room, layout: { enqueue: fn => fn() },
    store: { data: {}, getClassroom: () => room, save: async () => {} },
  };
  plugin.bookNotes = new BookNotes(plugin);
  let pending;
  const explorer = { plugin, run: fn => { pending = fn(); }, refresh() {} };
  const library = () => libraryFor(explorer, room, room, {});
  function drop(item) {
    const lib = library();
    const el = { dataset: {} };
    lib.target(el, lib.books[0]);
    const source = {};
    lib.drag(source, item);
    const dataTransfer = { setData() {} };
    const event = { dataTransfer, preventDefault() {}, stopPropagation() {} };
    source.ondragstart(event);
    const expected = item.kind === 'folder' ? 'Link chapter folder' : 'Add as resource';
    assert.equal(el.shDropHint(false), expected);
    el.ondragover(event);
    assert.equal(el.dataset.linkHint, expected);
    assert.equal(dataTransfer.dropEffect, 'link');
    assert.equal(dataTransfer.effectAllowed, 'all');
    el.ondrop(event);
    source.ondragend();
    return pending;
  }
  await drop({ kind: 'folder', path: 'Existing' });
  await drop(library().books[1]);
  const lib = library();
  assert.equal(lib.isBookFolder('Existing'), true);
  assert.equal(lib.isBookFolder('Existing/media'), true);
  assert.equal(lib.isBookFolder('Existing extras'), false);
  assert.equal(lib.books.length, 1);
  assert.equal(lib.books[0].extras[0].pdf, pdf);
  assert.equal(lib.topics.get('Topic.md')[0].type, 'Embedded');
  assert.equal(plugin.bookNotes.folder(sourceInfo(pdf), room), 'Existing');
  assert.equal(plugin.bookNotes.folder(sourceInfo(site), {}), null);
  assert.deepEqual(room.folderPaths, ['Existing']);
  assert.deepEqual(room.pdfPaths, [pdf]);
});

test('extraction embeds only after saving and never replaces an intervening edit', async () => {
  const { topicDialog } = require('../src/lib/topics');
  const Module = require('node:module');
  const originalLoad = Module._load;
  const buttons = [];
  const form = { createEl: () => ({ style: {}, focus() {} }), createDiv: () => ({}) };
  class Modal {
    contentEl = { createEl: () => form };
    setTitle() {}
    open() {}
    close() { this.onClose(); }
  }
  class Setting {
    addButton(cb) {
      this.buttonEl = {};
      buttons.push(this.buttonEl);
      cb(this);
    }
    setButtonText() { return this; }
    setCta() { return this; }
    onClick(fn) { this.buttonEl.onclick = fn; }
  }
  for (const edit of [false, true]) {
    const room = { name: 'Agents', id: 'room', notePaths: [] };
    const file = {}, created = {}, body = '## Handoffs\nText';
    let text = body;
    const editor = { getValue: () => text, replaceRange: value => { text = value; } };
    const plugin = {
      getActiveClassroom: () => room,
      store: { getClassroom: () => room, save: () => { if (edit) text += ' changed'; } },
      explorer: { closedGroups: new Set(), refresh() {} },
      app: { vault: {
        getAbstractFileByPath: path => room.notePaths.includes(path) ? created : null,
        createFolder() {}, create(path, content) { created.path = path; created.content = content; return created; },
        cachedRead: () => created.content,
      }, fileManager: { generateMarkdownLink: () => '[[Handoffs]]' } },
    };
    try {
      Module._load = (name, ...args) => name === 'obsidian' ? { Modal, Setting } : originalLoad(name, ...args);
      topicDialog(plugin, room, { view: { editor, file }, editor, file, original: body, body });
    } finally { Module._load = originalLoad; }
    assert.deepEqual(buttons.splice(0).map(button => button.type), ['button', 'submit']);
    await form.onsubmit();
    assert.equal(created.content, body);
    assert.deepEqual(room.notePaths, [created.path]);
    assert.equal(text, edit ? body + ' changed' : '![[Handoffs]]');
  }
});

test('book subtitle keeps the primary format first and lists linked formats once', () => {
  const { bookFormats } = require('../src/lib/book-focus');
  const web = sourceInfo({ url: 'https://livebook.manning.com/book/agents/chapter-5' });
  const pdf = sourceInfo('Agents.pdf');
  const formats = (primary, ...extras) => bookFormats({ ...primary, extras });
  assert.deepEqual(formats(web, pdf, sourceInfo('Other.pdf')), [['Manning online', 'globe'], ['PDF', 'file-text']]);
  assert.deepEqual(formats(pdf), [['PDF', 'file-text']]);
  assert.deepEqual(formats(sourceInfo({ url: 'https://learning.oreilly.com/library/view/title/123/' })),
    [["O'Reilly online", 'globe']]);
  assert.deepEqual(formats(sourceInfo({ url: 'https://example.com/book/agents' })),
    [['Website · example.com', 'globe']]);
});

test('topic notes link to courses and lectures and count both books and courses', async () => {
  const courseSite = {
    id: 'c1',
    title: 'CS329Z',
    url: 'https://www.youtube.com/playlist?list=PL1',
    course: {
      provider: 'youtube',
      folder: 'Courses/CS329Z',
      items: [{ id: 'youtube:v1', title: 'Lecture 1', url: 'https://www.youtube.com/watch?v=v1&list=PL1', note: 'Courses/CS329Z/L1.md' }],
    },
  };
  const bookSite = { title: 'Agents Book', url: 'https://livebook.manning.com/book/agents' };
  const room = { websites: [bookSite, courseSite], pdfPaths: [], notePaths: ['Topic.md'], folderPaths: [] };
  const plugin = {
    app: {
      vault: { getAbstractFileByPath: path => path === 'Courses/CS329Z/L1.md' ? { path } : null },
      metadataCache: {
        getFileCache: file => file.path === 'Courses/CS329Z/L1.md' ? { links: [{ link: 'Topic' }] } : null,
        getFirstLinkpathDest: () => ({ path: 'Topic.md' }),
      },
    },
    getActiveClassroom: () => room,
    layout: { enqueue: fn => fn() },
    store: { data: {}, getClassroom: () => room, save: async () => {} },
  };
  plugin.bookNotes = new BookNotes(plugin);
  let pending;
  const explorer = { plugin, run: fn => { pending = fn(); }, refresh() {} };
  let lib = libraryFor(explorer, room, room);
  assert.equal(lib.topics.get('Topic.md').length, 1);
  assert.equal(lib.topics.get('Topic.md')[0].book.label, 'CS329Z');
  assert.equal(lib.topics.get('Topic.md')[0].file.basename, 'Lecture 1');

  const el = { dataset: {} };
  lib.target(el, lib.books[0]);
  explorer.libraryDrag = { room, item: { kind: 'topic', path: 'Topic.md' } };
  el.ondrop({ preventDefault() {}, stopPropagation() {} });
  await pending;

  lib = libraryFor(explorer, room, room);
  let metaText;
  lib.topicRow({}, 'Topic.md', (_parent, _icon, _title, meta) => {
    metaText = meta;
    return { dataset: {} };
  });
  assert.equal(metaText, '1 book · 1 course');
});

test('videos and demoted links can attach as book supplements and toggle between Books and Video and links', async () => {
  const { bookFormats } = require('../src/lib/book-focus');
  const bookSite = { id: 'b1', title: 'Book', url: 'https://livebook.manning.com/book/agents' };
  const blogSite = { id: 'w1', title: 'Blog', url: 'https://example.com/post', asLink: true };
  const videoSite = { id: 'v1', title: 'Talk', url: 'https://www.youtube.com/watch?v=abc12345' };
  const room = { websites: [bookSite, blogSite, videoSite], pdfPaths: [], notePaths: [], folderPaths: [] };
  const plugin = {
    app: { vault: { getAbstractFileByPath: () => null }, metadataCache: { getFileCache: () => null } },
    getActiveClassroom: () => room,
    layout: { enqueue: fn => fn() },
    store: { data: {}, getClassroom: () => room, save: async () => {} },
  };
  plugin.bookNotes = new BookNotes(plugin);
  let pending;
  const explorer = { plugin, run: fn => { pending = fn(); }, refresh() {} };
  let lib = libraryFor(explorer, room, room);
  assert.deepEqual(lib.books.map(b => b.label), ['Book']);

  const el = { dataset: {} };
  lib.target(el, lib.books[0]);
  explorer.libraryDrag = { room, item: lib.sources.get(sourceInfo(videoSite).key) };
  el.ondrop({ preventDefault() {}, stopPropagation() {} });
  await pending;

  lib = libraryFor(explorer, room, room);
  assert.equal(lib.books[0].extras.length, 1);
  assert.equal(lib.books[0].extras[0].value, videoSite);
  assert.deepEqual(bookFormats(lib.books[0]), [['Manning online', 'globe'], ['Video', 'circle-play']]);

  const booksHeader = { dataset: {} };
  lib.sectionTarget(booksHeader, 'Books');
  explorer.libraryDrag = { room, item: Object.assign(lib.sources.get(sourceInfo(blogSite).key), { field: 'websites', value: blogSite }) };
  booksHeader.ondragover({ preventDefault() {}, stopPropagation() {} });
  assert.equal(booksHeader.dataset.linkHint, 'Show in Books');
  booksHeader.ondrop({ preventDefault() {}, stopPropagation() {} });
  await pending;
  assert.equal(blogSite.asLink, undefined);

  const linksHeader = { dataset: {} };
  lib = libraryFor(explorer, room, room);
  lib.sectionTarget(linksHeader, 'Video and links');
  explorer.libraryDrag = { room, item: Object.assign(lib.sources.get(sourceInfo(blogSite).key), { field: 'websites', value: blogSite }) };
  linksHeader.ondragover({ preventDefault() {}, stopPropagation() {} });
  assert.equal(linksHeader.dataset.linkHint, 'Move to Video and links');
  linksHeader.ondrop({ preventDefault() {}, stopPropagation() {} });
  await pending;
  assert.equal(blogSite.asLink, true);
});

test('multiple web articles on the same domain coexist as separate books in libraryFor', () => {
  const post1 = { id: 'z1', title: 'Streaming Features', url: 'https://www.zipline.ai/blog/approaches-to-streaming-features' };
  const post2 = { id: 'z2', title: 'Backfill Engine', url: 'https://www.zipline.ai/blog/backfill-engine' };
  const room = { websites: [post1, post2], pdfPaths: [], notePaths: [], folderPaths: [] };
  const plugin = {
    app: { vault: { getAbstractFileByPath: () => null }, metadataCache: { getFileCache: () => null } },
    getActiveClassroom: () => room,
    layout: { enqueue: fn => fn() },
    store: { data: {}, getClassroom: () => room, save: async () => {} },
  };
  plugin.bookNotes = new BookNotes(plugin);
  const explorer = { plugin, run: fn => fn(), refresh() {} };
  const lib = libraryFor(explorer, room, room);
  assert.deepEqual(lib.books.map(b => b.label), ['Streaming Features', 'Backfill Engine']);
});
