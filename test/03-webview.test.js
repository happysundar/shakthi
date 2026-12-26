const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
let webview;
try {
  Module._load = function (name, ...args) {
    if (name === 'obsidian') return { ItemView: class {}, Notice: class {} };
    return originalLoad.call(this, name, ...args);
  };
  webview = require('../src/lib/webview');
} finally {
  Module._load = originalLoad;
}
const { AutoLoginRunner, CredentialResolver, WebviewManager, isAuthUrl, isSameBookOrCourse } = webview;

test('bookmark overrides beat domain preferences and Manning is the sole custom default', () => {
  const { browserFor } = require('../src/lib/browser');
  const url = 'https://livebook.manning.com/book/a';
  assert.equal(browserFor({ url }), 'shakthi');
  assert.equal(browserFor({ url: 'https://manning.com.example.org/' }), 'native');
  const prefs = { browserPreferences: { 'manning.com': 'native', 'oreilly.com': 'shakthi' } };
  assert.equal(browserFor({ url, browser: 'default' }, prefs), 'native');
  assert.equal(browserFor({ url, browser: 'shakthi' }, prefs), 'shakthi');
  assert.equal(browserFor({ url: 'https://learning.oreilly.com/home/' }, prefs), 'shakthi');
});

test('legacy bookmarks retain their original URL, dropping only the public O’Reilly redirect', () => {
  const { normalizeClassroom } = require('../src/lib/store');
  const startUrl = 'https://learning.oreilly.com/library/view/book/123/';
  const chapter = startUrl + 'ch01.html#section';
  const room = normalizeClassroom({ websites: [
    { startUrl, url: chapter, videoTime: 13 },
    { startUrl, url: chapter.replace('learning.', 'www.') },
  ] });
  assert.equal(room.websites[0].url, startUrl);
  assert.equal(room.websites[0].resumeUrl, chapter);
  assert.equal(room.websites[0].videoTime, 13);
  assert.equal(room.websites[1].url, startUrl);
  assert.equal(room.websites[1].resumeUrl, undefined);
  assert.deepEqual(normalizeClassroom(room), room);
});

test('native reader restores once, captures the next chapter, and honors original and alternate opens', async () => {
  const { PositionMemory } = require('../src/lib/memory');
  const url = 'https://learning.oreilly.com/library/view/book/123/';
  const site = { id: 'book', url, startUrl: url, resumeUrl: url + 'ch01.html' };
  const room = { id: 'study', websites: [site] };
  let live, restores = 0, saves = 0;
  const guest = Object.assign(new EventTarget(), { getURL: () => live });
  const leaf = { async setViewState({ type, state }) {
    live = state.url;
    this.view = { leaf, getViewType: () => type, contentEl: { querySelector: () => guest } };
  } };
  const memory = new PositionMemory({});
  memory.restoreWebviewState = async () => { restores++; };
  memory.captureWebviewState = async () => ({
    pageUrl: live, videoPresent: false, scrollState: { ratio: .5, scrollTop: 140 },
  });
  const manager = new WebviewManager({ memory, store: {
    data: { activeClassroomId: room.id }, getClassroom: () => room, save: async () => { saves++; },
  } });
  await manager.openUrlInLeaf(leaf, site);
  assert.equal(live, site.resumeUrl);
  const reader = manager.native.get(leaf.view);
  live = url + 'ch02.html#heading';
  guest.dispatchEvent(new Event('dom-ready'));
  await reader.captureProgress();
  assert.equal(restores, 1);
  assert.equal(saves, 1);
  assert.equal(site.url, url);
  assert.equal(site.resumeUrl, live);
  const last = live;
  live = live.replace('learning.', 'www.');
  await reader.captureProgress();
  assert.equal(site.resumeUrl, last);
  await manager.openUrlInLeaf(leaf, { ...site, original: true });
  assert.equal(live, url);
  await manager.native.get(leaf.view).captureProgress();
  assert.equal(site.resumeUrl, last);
  assert.equal(restores, 1);
  await manager.openUrlInLeaf(leaf, { ...site, browser: 'shakthi' });
  assert.equal(leaf.view.getViewType(), 'shakthi-web-view');
  assert.equal(site.browser, undefined);
  manager.dispose();
});

test('tracks adjacent chapters but ignores neighboring books, auth redirects, and external detours', () => {
  const book = 'https://learning.oreilly.com/library/view/algorithms/978123/ch01.html';
  assert.equal(isSameBookOrCourse(book, book.replace('ch01', 'ch02')), true);
  assert.equal(isSameBookOrCourse(book, book.replace('978123', '978124')), false);
  assert.equal(isSameBookOrCourse(book, book.replace('oreilly.com', 'oreilly.com.bad.example')), false);
  assert.equal(isSameBookOrCourse('https://www.coursera.org/learn/course/lecture/123',
    'https://www.coursera.org/learn/course/lecture/456'), true);
  assert.equal(isSameBookOrCourse('https://www.coursera.org/learn/course/lecture/123',
    'https://www.coursera.org/?authMode=login'), false);
  assert.equal(isSameBookOrCourse('https://www.youtube.com/watch?v=abc&t=25', 'https://youtu.be/abc'), true);
  assert.equal(isSameBookOrCourse('https://www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=def'), false);
  assert.equal(isSameBookOrCourse('https://livebook.manning.com/book/title/chapter-1',
    'https://livebook.manning.com/book/title/chapter-2'), true);
  assert.equal(isAuthUrl('https://www.oreilly.com/member/login/'), true);
  assert.equal(isAuthUrl('https://www.oreilly.com/library/view/authentication/123'), false);
});

test('prefetch queues CLI jobs, resolves item IDs and domains, and reuses cached credentials', async () => {
  const sites = {
    'manning.com': { domain: 'manning.com', use1Password: true, opItem: 'first' },
    'oreilly.com': { domain: 'oreilly.com', use1Password: true },
  };
  const commands = [];
  let inFlight = 0;
  const manager = new WebviewManager({
    app: {}, store: { getSiteLoginForUrl: value => sites[new URL(value).hostname] },
  }, async args => {
    assert.equal(++inFlight, 1);
    commands.push(args.slice(1, 3).join(' '));
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
    if (args[1] === 'list') return [
      { id: 'first', title: 'Manning login' },
      { id: 'second', urls: [{ href: 'https://learning.oreilly.com/' }] },
    ];
    return { fields: [{ purpose: 'USERNAME', value: args[2] }, { purpose: 'PASSWORD', value: 'example-secret' }] };
  });
  const classroom = { websites: [
    { url: 'https://manning.com/books/example' }, { url: 'https://oreilly.com/books/example', browser: 'shakthi' },
    { url: 'https://www.coursera.org/learn/native' },
    { url: 'https://manning.com/books/other' }, { url: 'http://oreilly.com/' },
  ] };
  await Promise.all([manager.prefetchClassroomCredentials(classroom), manager.prefetchClassroomCredentials(classroom)]);
  assert.deepEqual(commands, ['list --categories', 'get first', 'list --categories', 'get second']);
  assert.deepEqual(await manager.credentials.resolve(sites['oreilly.com']), { username: 'second', password: 'example-secret' });
  manager.invalidateCredentials();
  await manager.credentials.resolve(sites['manning.com']);
  assert.equal(commands.length, 6);
});

test('credential resolution uses the Keychain and then the sync fallback', async () => {
  const resolver = new CredentialResolver({ app: { secretStorage: { getSecret: id => id === 'known' ? 'keychain' : null } } },
    async () => { throw new Error('CLI unavailable'); });
  const common = { domain: 'example.com', username: 'person', use1Password: true, syncedPassword: 'sync' };
  assert.deepEqual(await resolver.resolve({ ...common, id: 'a', passwordSecret: 'known' }),
    { username: 'person', password: 'keychain' });
  assert.deepEqual(await resolver.resolve({ ...common, id: 'b', passwordSecret: 'unknown' }),
    { username: 'person', password: 'sync' });
});

test('login enforces HTTPS and domain checks, serializes tabs, and honors CAPTCHA cooldown', async () => {
  const site = { domain: 'example.com' };
  const manager = {
    plugin: { store: { getSiteLoginForUrl: () => site } },
    credentials: { resolve: async () => ({ username: 'person', password: 'fake-secret' }) },
  };
  let time = 10;
  const runner = new AutoLoginRunner(manager, () => time);
  const url = 'https://www.example.com/login';
  const commands = [];
  const view = {
    currentUrl: () => url,
    wv: { executeJavaScript: async js => {
      commands.push(js);
      await new Promise(resolve => setImmediate(resolve));
      return commands.length === 1 ? 'captcha' : commands.length === 2 ? 'password' : 'submitted';
    } },
  };
  assert.equal(await runner.run(view, 'http://example.com/login'), false);
  assert.equal(await runner.run(view, 'https://example.com.evil.example/login'), false);
  const work = runner.run(view, url);
  assert.equal(await runner.run(view, url), false);
  assert.equal(await work, true);
  assert.equal(await runner.run(view, url), false);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].includes('fake-secret'), false);
  time += 45_000;
  assert.equal(await runner.run(view, url), true);
  assert.equal(view.loginSubmitted, true);
  assert.equal(await runner.run(view, url), false);
  assert.equal(commands.length, 3);
});

const chapter = 'https://livebook.manning.com/book/example/chapter-2#section';
const bareLogin = 'https://login.manning.com/login';
function manningView(url) {
  const navigations = [];
  const store = { getSiteLoginForUrl: () => ({ domain: 'manning.com', loginUrl: bareLogin }) };
  const view = Object.assign(Object.create(webview.ShakthiWebView.prototype), {
    state: { url: chapter }, currentUrl: () => url, plugin: { store },
    navigate: target => navigations.push(target), manager: { login: { run: async () => false } },
  });
  return { view, navigations };
}

test('Manning Login stays on the chapter after an unsuccessful autofill', async () => {
  const { view, navigations } = manningView(chapter);
  await view.requestLogin();
  assert.deepEqual(navigations, []);
});

test('bare CAS never receives credentials and Login recovers the book', async () => {
  const { view, navigations } = manningView(bareLogin);
  const runner = new AutoLoginRunner({ plugin: view.plugin });
  assert.equal(await runner.run(view, bareLogin, true), false);
  await view.requestLogin();
  assert.deepEqual(navigations, [chapter]);
});

test('Manning service callback is not interrupted by chapter recovery', async () => {
  const { view, navigations } = manningView('https://livebook.manning.com/return?ticket=test');
  view.pendingTargetUrl = chapter;
  view.loginSubmitted = true;
  await view.tryLogin();
  assert.deepEqual(navigations, []);
  assert.equal(view.pendingTargetUrl, chapter);
});

test('LiveBook inspects the open password form before the header trigger', async () => {
  const { view } = manningView(chapter);
  const vm = require('node:vm');
  let inspected = false;
  view.wv = { executeJavaScript(code) {
    const result = vm.runInNewContext(code, { location: new URL(chapter), document: {
      querySelector: () => null,
      querySelectorAll: () => [{ textContent: 'Sign in', getClientRects: () => [1] }],
    } });
    assert.equal(result, 'password');
    inspected = true;
    return result;
  } };
  const runner = new AutoLoginRunner({ plugin: view.plugin, credentials: { resolve: async () => null } });
  await runner.run(view, chapter, true);
  assert.ok(inspected);
});

test('membership tracks the live page and active classroom across navigation and removal', () => {
  let url = chapter;
  let room = { name: 'Study', websites: [{ startUrl: chapter }] };
  const view = Object.assign(Object.create(webview.ShakthiWebView.prototype), {
    ready: true, currentUrl: () => url, plugin: { getActiveClassroom: () => room },
    addButton: {}, membership: {},
  });
  function check(saved, canAdd) {
    view.refreshMembership();
    assert.equal(!view.membership.hidden, saved);
    assert.equal(!view.addButton.hidden, canAdd);
  }
  check(true, false);
  url = chapter.replace('chapter-2', 'chapter-4');
  check(true, false);
  url = chapter.replace('example', 'different-book');
  check(false, true);
  url = bareLogin;
  check(false, false);
  url = chapter;
  room.websites = [];
  check(false, true);
  room = null;
  check(false, false);
});

test('saving a page changes the toolbar and a repeated click cannot create a duplicate', async () => {
  const room = { name: 'Study', websites: [] };
  const store = { data: {}, getClassroom: () => room, save: async () => {} };
  const view = Object.assign(Object.create(webview.ShakthiWebView.prototype), {
    ready: true, currentUrl: () => chapter, plugin: { store, getActiveClassroom: () => room },
    addButton: {}, membership: {}, wv: { getTitle: () => 'Book', getURL: () => chapter, executeJavaScript: async () => false },
  });
  await view.addBookmark();
  await view.addBookmark();
  assert.equal(room.websites.length, 1);
  assert.equal(room.websites[0].savedFrom, 'shakthi');
  assert.equal(view.membership.hidden, false);
  assert.equal(view.addButton.hidden, true);
});

test('native Web Viewer action saves the live chapter once and the command follows the active tab', async t => {
  const room = { websites: [], name: 'Reading' };
  let click, command, cleanup, url = chapter + '#section';
  const previous = global.document;
  global.document = { createElement() { assert.fail('Saving must not launch a second browser'); } };
  t.after(() => { if (previous) global.document = previous; else delete global.document; });
  const button = { isConnected: true, remove() { this.isConnected = false; } };
  const view = {
    getViewType: () => 'webviewer',
    getState: () => ({ url: 'https://example.org/' }),
    contentEl: { querySelector: selector => selector === 'webview'
      ? { getURL: () => url, getTitle: () => 'Chapter' } : null },
    addAction(icon, label, fn) { click = fn; return button; },
  };
  const workspace = { activeLeaf: { view }, getLeavesOfType: () => [{ view }], on() {}, onLayoutReady: fn => fn() };
  const manager = new WebviewManager({
    app: { workspace }, store: { getClassroom: () => room, save: async () => {} }, getActiveClassroom: () => room,
    registerView() {}, registerEvent() {}, register(fn) { cleanup = fn; },
    addCommand(cmd) { command = cmd; }, run: fn => fn(),
  });
  manager.registerView();
  await click();
  assert.equal(room.websites[0].url, url);
  assert.equal(room.websites[0].browser, 'native');
  assert.equal(room.websites[0].title, 'Chapter');
  assert.equal(command.checkCallback(false), true);
  url = 'https://example.org/login';
  await click();
  assert.equal(room.websites.length, 1);
  workspace.activeLeaf = { view: { getViewType: () => 'markdown' } };
  assert.equal(command.checkCallback(true), false);
  const added = [];
  manager.plugin.explorer = { addFileToClassroom: (file, target) => added.push([file.path, target]) };
  for (const path of ['Note.md', 'Book.pdf', 'Map.canvas', 'Image.png']) {
    workspace.activeLeaf.view.file = { path };
    assert.equal(command.checkCallback(true), true);
    assert.equal(command.checkCallback(false), true);
    assert.deepEqual(added.pop(), [path, room]);
  }
  cleanup();
  assert.equal(button.isConnected, false);
});

test('a 403 in the current reader does not block saving a bookmark', async () => {
  const room = { websites: [], name: 'Reading' };
  const view = Object.assign(Object.create(webview.ShakthiWebView.prototype), {
    httpError: true, currentUrl: () => chapter, wv: { getTitle: () => 'Chapter' },
    plugin: { store: { getClassroom: () => room, save: async () => {} }, getActiveClassroom: () => room },
  });
  await view.addBookmark();
  assert.equal(room.websites[0].url, chapter);
});

test('calendar uses chapter labels without storing web addresses or sign-in details', () => {
  const { webMaterial } = require('../src/lib/history');
  const room = { websites: [{ id: 'book', title: 'My Book', url: chapter }] };
  const view = { ready: true, wv: { getTitle: () => chapter }, currentUrl: () => chapter };
  const item = webMaterial(room, view);
  assert.equal(item.siteId, 'book');
  assert.match(item.title, /Chapter 2/);
  assert.ok(!JSON.stringify(item).includes('https:'));
  view.currentUrl = () => bareLogin;
  assert.equal(webMaterial(room, view), null);
});

test('Coursera hash login is never saved as a lecture position', () => {
  const url = 'https://www.coursera.org/learn/ml#authMode=login';
  assert.equal(isAuthUrl(url), true);
  assert.equal(webview.studyUrl(url), null);
});

test('Coursera distinguishes preloaded frames from an active challenge and accepts only its local dialog form', async () => {
  const location = new URL('https://www.coursera.org/learn/ml#authMode=login');
  let challenge = false, action = 'javascript:void(0)', clicks = 0;
  const runner = new AutoLoginRunner({
    plugin: { store: { getSiteLoginForUrl: () => ({ domain: 'coursera.org' }) } },
    credentials: { resolve: async () => ({ password: 'fixture' }) },
  });
  const button = { isConnected: true, getClientRects: () => [1], click: () => clicks++, getAttribute: () => null };
  const field = { value: 'fixture', getClientRects: () => [1],
    form: { querySelectorAll: () => [button], closest: () => true, getAttribute: () => action } };
  const view = { currentUrl: () => location.href, wv: { executeJavaScript(code) {
    return require('node:vm').runInNewContext(code, { location, URL, setTimeout: fn => fn(), document: {
      querySelectorAll: selector => selector.includes('iframe') ? [{ checkVisibility: () => challenge }] :
        selector.includes('type="password"') ? [field] : [],
    }, MutationObserver: class { observe() {} disconnect() {} }, clearTimeout() {} });
  } } };
  await runner.run(view, location.href);
  assert.equal(clicks, 1);
  challenge = true;
  runner.cooldowns.clear();
  await runner.run(view, location.href);
  assert.equal(clicks, 1);
});
