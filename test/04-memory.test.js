const assert = require('node:assert/strict');
const Module = require('node:module');
const vm = require('node:vm');
const { test } = require('node:test');
const {
  PositionMemory, formatTimestamp, parseTimestampFromUrl, rewriteYouTubeTimestampUrl,
} = require('../src/lib/memory');

// The app loads ItemView in the webview module. Stub it so memory can use its real URL classifier.
const load = Module._load;
try {
  Module._load = function (id, ...args) {
    if (id === 'obsidian') return { ItemView: class {} };
    return load.call(this, id, ...args);
  };
  require('../src/lib/webview');
} finally {
  Module._load = load;
}

const chapterA = 'https://livebook.manning.com/book/example/chapter-1';
const chapterB = 'https://livebook.manning.com/book/example/chapter-2';
const scroll = (ratio, id = 'anchor') => ({
  ratio, scrollTop: ratio * 1000, selector: '#reader', anchorId: id, textSnippet: 'A paragraph',
});
const caught = (ratio, videoTime = 0, navigationStartedAt) => ({
  scrollState: scroll(ratio), videoTime, videoPresent: true, navigationStartedAt,
});

test('formats, parses, and rewrites video timestamps', () => {
  assert.equal(formatTimestamp(3), '00:03');
  assert.equal(formatTimestamp(101), '01:41');
  assert.equal(formatTimestamp(3607), '1:00:07');
  assert.equal(parseTimestampFromUrl('https://youtu.be/abc?t=1h2m3s'), 3723);
  assert.equal(parseTimestampFromUrl(chapterA + '#shakthi-t=18.5'), 18.5);
  assert.equal(parseTimestampFromUrl(chapterA + '?t=4'), null);
  assert.equal(parseTimestampFromUrl('https://youtu.be/abc?t=-1'), null);
  assert.equal(rewriteYouTubeTimestampUrl('https://www.youtube.com/watch?v=abc&t=1#t=3', 27.8),
    'https://www.youtube.com/watch?v=abc&t=27');
  assert.equal(rewriteYouTubeTimestampUrl(chapterA, 3), chapterA);
});

test('stores last position and high-water mark independently on each chapter', () => {
  const memory = new PositionMemory({});
  const entry = { url: chapterA, videoTime: 0, scrollState: null, maxScrollState: null };
  assert.equal(memory.updateWebsiteProgress(entry, caught(0.8), chapterA), true);
  assert.equal(memory.updateWebsiteProgress(entry, caught(0.2), chapterA), true);
  assert.deepEqual(entry.scrollState, scroll(0.2));
  assert.deepEqual(entry.maxScrollState, scroll(0.8));
  assert.equal(memory.updateWebsiteProgress(entry, caught(0.2), chapterA), false);
  memory.updateWebsiteProgress(entry, caught(0.3), chapterB);
  assert.deepEqual(entry.maxScrollState, scroll(0.3));
  memory.updateWebsiteProgress(entry, caught(0.1), chapterA);
  assert.deepEqual(entry.maxScrollState, scroll(0.8));
  assert.deepEqual(entry.chapterProgress[chapterB].scrollState, scroll(0.3));
  memory.updateWebsiteProgress(entry, caught(0.5), chapterA + '#2');
  assert.equal(entry.progressChapter, chapterA);
  assert.deepEqual(entry.scrollState, scroll(0.5));
  assert.deepEqual(entry.maxScrollState, scroll(0.8));
});

test('ignores authentication navigations, stale document samples, and early zeros', () => {
  const memory = new PositionMemory({});
  const url = 'https://www.youtube.com/watch?v=abc&t=13';
  const entry = { url, videoTime: 13, scrollState: scroll(0.4), maxScrollState: scroll(0.6) };
  assert.equal(memory.updateWebsiteProgress(entry, caught(0), 'https://accounts.youtube.com/login'), false);
  assert.equal(memory.updateWebsiteProgress(entry, { ...caught(0), pageUrl: chapterA }, url), false);
  assert.equal(memory.updateWebsiteProgress(entry, caught(0, 0, Date.now()), url), false);
  assert.equal(memory.updateWebsiteProgress(entry, caught(0, 0, Date.now() - 4100), url), true);
  assert.equal(entry.videoTime, 0);
  assert.equal(entry.url, url);
  assert.ok(entry.resumeUrl.endsWith('&t=0'));
  assert.deepEqual(entry.scrollState, scroll(0));
});

test('restores furthest anchor in the inner container and cancels retries on wheel input', async () => {
  const memory = new PositionMemory({});
  let top;
  const anchor = { getBoundingClientRect: () => ({ top: 140 }) };
  const root = {};
  const container = {
    scrollTop: 45, scrollHeight: 1000, clientHeight: 200, clientTop: 0,
    contains: element => element === anchor,
    getBoundingClientRect: () => ({ top: 100 }),
    scrollTo: options => { top = options.top; },
  };
  const timers = new Map();
  const handlers = new Map();
  const window = {
    addEventListener: (type, fn) => handlers.set(type, fn),
    removeEventListener: type => handlers.delete(type),
  };
  const document = {
    scrollingElement: root,
    querySelector: selector => selector === '#reader' ? container : null,
    getElementById: id => id === 'furthest' ? anchor : null,
  };
  const wv = {
    getURL: () => chapterA,
    executeJavaScript: async code => vm.runInNewContext(code, {
      document, window, location: { href: chapterA },
      setTimeout: (fn, ms) => { timers.set(ms, fn); return ms; },
      clearTimeout: ms => timers.delete(ms),
    }),
  };
  await memory.restoreWebviewState(wv, {
    url: chapterA, scrollState: scroll(0.2), maxScrollState: { ...scroll(0.8, 'furthest'), anchorOffset: 10 },
  }, { useFurthest: true });
  assert.deepEqual([...timers.keys()], [0, 250, 900, 1800, 1850]);
  timers.get(0)();
  assert.equal(top, 75);
  handlers.get('wheel')({ type: 'wheel', isTrusted: true });
  assert.equal(timers.size, 0);
  assert.equal(handlers.size, 0);
});

test('a requested video timestamp overrides chapter progress', async () => {
  const memory = new PositionMemory({});
  const url = chapterA + '#shakthi-t=56';
  const video = { readyState: 1, duration: 80, currentTime: 0, paused: false };
  const callbacks = [];
  const wv = {
    getURL: () => url,
    executeJavaScript: async code => vm.runInNewContext(code, {
      document: { querySelectorAll: () => [video] },
      window: { addEventListener() {}, removeEventListener() {} },
      location: { href: url },
      setTimeout: fn => callbacks.push(fn),
      clearTimeout() {},
    }),
  };
  await memory.restoreWebviewState(wv, { url: chapterA, videoTime: 33 });
  callbacks[0]();
  assert.equal(video.currentTime, 56);
});

function noteFixture() {
  const writes = [];
  const inserts = [];
  const obsidian = {
    app: {
      vault: {
        adapter: { exists: async () => false },
        getAvailablePathForAttachment: async name => 'images/' + name,
        createFolder: async folder => writes.push(folder),
        createBinary: async (path, bytes) => writes.push([path, Buffer.from(bytes)]),
      },
    },
    layout: {
      getActiveLeftMarkdownLeaf: () => ({
        view: { file: { path: 'Notes/study.md' }, editor: { replaceSelection: markdown => inserts.push(markdown) } },
      }),
    },
  };
  return { memory: new PositionMemory(obsidian), writes, inserts };
}

test('stamps an unprotected video frame and a timestamp into the left note', async () => {
  const { memory, writes, inserts } = noteFixture();
  const rect = { x: 3, y: 4, width: 500, height: 300 };
  const captured = Buffer.from('frame data');
  const wv = {
    executeJavaScript: async () => ({ time: 84.7, rect, url: chapterA }),
    capturePage: async region => {
      assert.deepEqual(region, rect);
      return { toPNG: () => captured };
    },
  };
  const markdown = await memory.stampVideoToNote(wv, chapterA, 'Chapter 1');
  assert.equal(writes[0], 'images');
  assert.deepEqual(writes[1][1], captured);
  assert.equal(inserts[0], markdown);
  assert.equal(markdown,
    '![[' + writes[1][0] + '|450]]\n[⏱ 01:24 - Chapter 1](<' + chapterA + '#shakthi-t=84>)');
});

test('skips protected video before trying canvas or a screenshot', async () => {
  const { memory, writes, inserts } = noteFixture();
  const wv = {
    executeJavaScript: async code => vm.runInNewContext(code, {
      document: {
        querySelectorAll: () => [{ paused: false, mediaKeys: {} }],
        createElement: () => assert.fail('Protected video must not be drawn'),
      },
    }),
    capturePage: async () => assert.fail('Protected video must not use a screenshot'),
  };
  assert.equal(await memory.stampVideoToNote(wv, chapterA, 'Chapter 1'), null);
  assert.deepEqual(writes, []);
  assert.deepEqual(inserts, []);
});

test('seeds the Lumen local cache before open and restores the native PDF viewer', async () => {
  const { memory, inserts } = noteFixture();
  const path = 'Books/Test.pdf';
  const file = { path };
  const saved = [];
  const lumen = { settings: {}, viewState: { localStorage: {
    getItem: () => JSON.stringify({ version: 1, pdfs: { 'Keep.pdf': { zoom: 1.1 } } }),
    setItem: (key, value) => saved.push([key, JSON.parse(value)]),
  } } };
  memory.plugin.app.vault.getAbstractFileByPath = () => file;
  memory.plugin.app.vault.getName = () => 'Study vault';
  memory.plugin.app.plugins = { getPlugin: () => lumen };
  const pdfViewer = { currentPageNumber: 1, currentScale: 1, pagesCount: 75 };
  const leaf = {
    openFile: async (target, options) => {
      assert.equal(target, file);
      assert.deepEqual(options, { eState: { subpath: '#page=8' }, active: true });
      assert.equal(lumen.settings.pdfViewState.pdfs[path].page, 8);
      assert.equal(saved[0][0], 'lumen-pdf-annotator:pdf-view-state:v1:Study%20vault');
      assert.equal(saved[0][1].pdfs[path].zoom, 1.7);
      assert.equal(saved[0][1].pdfs['Keep.pdf'].zoom, 1.1);
      leaf.view = { file, viewer: { child: { pdfViewer: { pdfViewer } } } };
    },
  };
  await memory.openPdfAtSavedPage(leaf, path, { page: 8, zoom: 1.7 });
  assert.deepEqual(memory.capturePdfLeafState(leaf), { file: path, page: 8, zoom: 1.7 });
  assert.equal(await memory.stampPdfPageToNote(leaf), '[[Books/Test.pdf#page=8|📄 Test - Page 8]]');
  assert.equal(inserts.length, 1);
});

test('captures a Lumen reader page and zoom', () => {
  const memory = new PositionMemory({});
  const file = { path: 'Books/Test.pdf' };
  const leaf = { view: {
    file, currentZoom: () => 1.25,
    containerEl: { querySelector: () => ({ value: '12' }) },
  } };
  assert.deepEqual(memory.capturePdfLeafState(leaf), { file: file.path, page: 12, zoom: 1.25 });
});

test('captures an inner scrolling reader, a text anchor, and active video', async () => {
  const memory = new PositionMemory({});
  const element = {
    id: 'reader',
    scrollTop: 120, scrollHeight: 550, clientHeight: 250, clientTop: 0,
    getBoundingClientRect: () => ({ width: 500, height: 250, top: 50, left: 250, right: 750 }),
    querySelectorAll: () => [{
      id: 'chapter-intro', textContent: ' A   paragraph ',
      getBoundingClientRect: () => ({ width: 450, top: 64, bottom: 94 }),
    }],
  };
  const root = {};
  const video = { currentTime: 34, paused: false, readyState: 4 };
  const wv = { executeJavaScript: async source => vm.runInNewContext(source, {
    document: {
      scrollingElement: root,
      elementFromPoint: () => element,
      querySelectorAll: () => [video],
    },
    window: { innerWidth: 1000, innerHeight: 500 },
    getComputedStyle: () => ({ overflowY: 'auto' }),
    CSS: { escape: value => value },
    location: { href: chapterA },
    performance: { timeOrigin: 1000 },
  }) };
  const result = await memory.captureWebviewState(wv);
  assert.deepEqual({ ...result.scrollState }, {
    ratio: 0.4, scrollTop: 120, selector: '#reader', anchorId: 'chapter-intro',
    textSnippet: 'A paragraph', anchorOffset: 14, scrollRange: 300,
  });
  assert.equal(result.videoTime, 34);
  assert.equal(result.videoPlaying, true);
  assert.equal(result.navigationStartedAt, 1000);
  memory.markWebviewNavigation(wv);
  assert.ok((await memory.captureWebviewState(wv)).navigationStartedAt > 1000);
});
