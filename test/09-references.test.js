const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { PositionMemory } = require('../src/lib/memory');
const original = Module._load;
let fileReference, installReferences;
try {
  Module._load = function (id, ...args) {
    if (id === 'obsidian') return { ItemView: class {}, Notice: class {} };
    return original.call(this, id, ...args);
  };
  require('../src/lib/webview');
  ({ fileReference, installReferences } = require('../src/lib/references'));
} finally { Module._load = original; }

test('web links capture a section, text fragment, page or video time and reject sign-in pages', async () => {
  const memory = new PositionMemory({});
  const state = { scrollState: { anchorId: 'part 4' } };
  const url = 'https://livebook.manning.com/book/test/chapter-4/';
  const view = { ready: true, currentUrl: () => url, wv: { getTitle: () => 'Book', executeJavaScript: async () => state } };
  assert.equal(await memory.webReference(view), '[Book](<' + url + '#part%204>)');
  state.scrollState = { textSnippet: 'Agent control and decision-making' };
  assert.match(await memory.webReference(view), /#:~:text=Agent%20control%20and/);
  state.scrollState = {};
  assert.equal(await memory.webReference(view), '[Book](<' + url + '>)');
  state.videoPresent = true;
  state.videoTime = 0;
  assert.equal(await memory.webReference(view), '[Book](<' + url + '>)');
  state.videoTime = 79.5;
  assert.equal(await memory.webReference(view), '[Book · 01:19](<' + url + '#shakthi-t=79>)');
  view.currentUrl = () => url + 'login';
  await assert.rejects(memory.webReference(view), /reading page/);
});

test('file references use a page, a heading, a video time or the image without embedding it', () => {
  const app = { fileManager: { generateMarkdownLink: (file, target, sub) => '![[' + file.path + sub + ']]' },
    metadataCache: { getFileCache: () => ({ headings: [{ heading: 'Intro', position: { start: { line: 2 } } }] }) } };
  const source = { getMode: () => 'source', editor: { getCursor: () => ({ line: 4 }) },
    contentEl: { querySelector: () => ({ currentTime: 52 }) } };
  for (const [type, path, hash] of [['pdf','a.pdf','#page=7'],['image','b.jpg',''],['markdown','c.md','#Intro'],['video','d.mp4','#t=52']]) {
    source.getViewType = () => type;
    source.file = { path };
    assert.equal(fileReference(app, { capturePdfLeafState: () => ({ page: 7 }) }, source, { file: { path: 'study.md' } }), '[[' + path + hash + ']]');
  }
});

test('insert keeps the selected text and rejects a destination switched during capture', async () => {
  const edits = [];
  const view = { file: { path: 'a.md' }, editor: { getCursor: side => side, replaceRange: (...args) => edits.push(args) },
    containerEl: { isConnected: true, getClientRects: () => [1] } };
  const plugin = { app: { workspace: { onLayoutReady() {}, on() {}, getLeavesOfType: () => [{ view }] } },
    memory: { leftEditor: () => view, webReference: async () => 'link' }, register() {}, registerEvent() {}, addCommand() {}, run: f => f() };
  installReferences(plugin);
  await plugin.insertReference({ wv: {} });
  const native = { getViewType: () => 'webviewer' };
  plugin.webviewManager = { readerFor(source) {
    assert.equal(source, native);
    return { wv: {}, ready: true };
  } };
  await plugin.insertReference(native);
  const pending = plugin.insertReference({ wv: {} });
  view.file = { path: 'other.md' };
  await assert.rejects(pending, /destination changed/);
  assert.deepEqual(edits, [['link','to'], ['link','to']]);
});
