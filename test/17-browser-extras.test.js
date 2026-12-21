const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const original = Module._load;
let nextZoomFactor, isOAuthPopupUrl, themeCss, attachBrowserExtras;
try {
  Module._load = function (id, ...args) {
    if (id === 'obsidian') return { setIcon() {} };
    return original.call(this, id, ...args);
  };
  ({ nextZoomFactor, isOAuthPopupUrl, themeCss, attachBrowserExtras } = require('../src/lib/browser-extras'));
} finally {
  Module._load = original;
}

function makeEl(tag = 'div') {
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    hidden: false,
    value: '',
    textContent: '',
    disabled: false,
    children: [],
    focused: false,
    selected: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn));
    },
    emit(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    createDiv() { const child = makeEl('div'); el.children.push(child); return child; },
    createSpan() { const child = makeEl('span'); el.children.push(child); return child; },
    createEl(t) { const child = makeEl(t); el.children.push(child); return child; },
    focus() { el.focused = true; },
    select() { el.selected = true; },
    remove() { el.removed = true; },
  };
  return el;
}

test('zoom steps clamp cleanly and reset to 100%', () => {
  assert.equal(nextZoomFactor(1, 1), 1.1);
  assert.equal(nextZoomFactor(1, -1), 0.9);
  assert.equal(nextZoomFactor(2, 1), 2);
  assert.equal(nextZoomFactor(0.5, -1), 0.5);
  assert.equal(nextZoomFactor(1.5, 0), 1);
});

test('OAuth popup classifier allows auth flows and popup dimensions, denies normal links', () => {
  assert.equal(isOAuthPopupUrl('https://accounts.google.com/o/oauth2/v2/auth'), true);
  assert.equal(isOAuthPopupUrl('https://appleid.apple.com/auth/authorize'), true);
  assert.equal(isOAuthPopupUrl('https://login.microsoftonline.com/common/oauth2/authorize'), true);
  assert.equal(isOAuthPopupUrl('https://example.org/sso/start'), true);
  assert.equal(isOAuthPopupUrl('https://example.org/login-window', 'width=500,height=600'), true);
  assert.equal(isOAuthPopupUrl('https://learning.oreilly.com/library/view/book/ch01.html'), false);
  assert.equal(isOAuthPopupUrl('javascript:alert(1)'), false);
});

test('themeCss handles auto, light, dark on light pages, and dark on already-dark pages', () => {
  assert.equal(themeCss('auto'), '');
  assert.match(themeCss('light'), /color-scheme: light/);
  assert.match(themeCss('dark', false), /invert\(0\.92\)/);
  assert.doesNotMatch(themeCss('dark', true), /invert/);
  assert.match(themeCss('dark', true), /color-scheme: dark/);
});

test('attachBrowserExtras wires Cmd+F, zoom, theme persistence, and OAuth popups with cleanup', async () => {
  const root = makeEl('div');
  const wv = makeEl('webview');
  const calls = { find: [], stop: 0, zoom: [], css: [], removedCss: [], navigated: [] };
  wv.findInPage = (q, opts) => calls.find.push([q, opts]);
  wv.stopFindInPage = () => calls.stop++;
  wv.setZoomFactor = f => calls.zoom.push(f);
  wv.insertCSS = async css => { calls.css.push(css); return 'key-' + calls.css.length; };
  wv.removeInsertedCSS = async key => calls.removedCss.push(key);
  wv.executeJavaScript = async () => false;
  wv.getWebContentsId = () => 42;

  const wcListeners = new Map();
  let windowHandler;
  const fakeWc = {
    on(ev, fn) { wcListeners.set(ev, fn); },
    removeListener(ev) { wcListeners.delete(ev); },
    setWindowOpenHandler(fn) { windowHandler = fn; },
  };
  const fakeRemote = {
    webContents: { fromId: id => (id === 42 ? fakeWc : null) },
    getCurrentWindow: () => ({ id: 'main-win' }),
  };

  const view = { navigate: url => calls.navigated.push(url) };
  const extras = attachBrowserExtras(view, root, wv, fakeRemote);
  wv.emit('dom-ready');

  // Cmd+F from inside the webview opens find bar and searches
  let prevented = false;
  wcListeners.get('before-input-event')({ preventDefault: () => { prevented = true; } }, { type: 'keyDown', key: 'f', meta: true });
  assert.equal(prevented, true);
  assert.equal(extras.bar.hidden, false);
  const input = extras.bar.children[0];
  const count = extras.bar.children[1];
  input.value = 'agent';
  input.emit('input');
  assert.deepEqual(calls.find[0], ['agent', { forward: true, findNext: false }]);
  wv.emit('found-in-page', { result: { activeMatchOrdinal: 2, matches: 5 } });
  assert.equal(count.textContent, '2 / 5');
  input.emit('keydown', { key: 'Escape', preventDefault() {} });
  assert.equal(extras.bar.hidden, true);
  assert.equal(calls.stop, 1);

  // Zoom via guest shortcut persists across navigation
  wcListeners.get('before-input-event')({ preventDefault() {} }, { type: 'keyDown', key: '=', meta: true });
  assert.equal(extras.getZoom(), 1.1);
  wv.emit('dom-ready');
  assert.equal(calls.zoom.at(-1), 1.1);

  // Per-tab theme injects and cleans up CSS
  await extras.setTheme('dark');
  assert.equal(calls.css.length, 1);
  await extras.setTheme('auto');
  assert.deepEqual(calls.removedCss, ['key-1']);

  // OAuth popup opens in shared partition; regular link stays in view
  const oauthRes = windowHandler({ url: 'https://accounts.google.com/o/oauth2/auth', features: '' });
  assert.equal(oauthRes.action, 'allow');
  assert.equal(oauthRes.overrideBrowserWindowOptions.webPreferences.partition, 'persist:shakthi-learning');
  assert.equal(oauthRes.overrideBrowserWindowOptions.parent.id, 'main-win');

  const normalRes = windowHandler({ url: 'https://example.org/chapter-2', features: '' });
  assert.equal(normalRes.action, 'deny');
  assert.deepEqual(calls.navigated, ['https://example.org/chapter-2']);

  // Tracked popup closes on dispose
  let popupClosed = false;
  wcListeners.get('did-create-window')({ isDestroyed: () => false, close: () => { popupClosed = true; } });
  extras.dispose();
  assert.equal(popupClosed, true);
  assert.equal(wcListeners.size, 0);
});
