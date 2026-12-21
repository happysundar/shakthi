const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

test('new tab shortcuts reuse their leaf, scope the reading picker and clean up', async () => {
  let picker, cleanup, sync, opened;
  const original = Module._load;
  let installNewTab, WebviewManager;
  try {
    Module._load = function (name, ...args) {
      if (name === 'obsidian') return {
        setIcon() {}, ItemView: class {},
        FuzzySuggestModal: class { setPlaceholder() {} open() { picker = this; } },
      };
      return original.call(this, name, ...args);
    };
    ({ installNewTab } = require('../src/lib/new-tab'));
    ({ WebviewManager } = require('../src/lib/webview'));
  } finally { Module._load = original; }
  const actions = [];
  const list = { querySelector: () => ({ className: 'text-icon-button native-action' }), createEl(tag, options) {
    assert.equal(tag, 'button');
    assert.equal(options.cls, 'text-icon-button native-action');
    const action = { parentElement: list, createSpan() {}, remove() { this.parentElement = null; } };
    actions.push(action);
    return action;
  } };
  const leaf = {
    view: { containerEl: { querySelector: () => list }, getViewType: () => 'webviewer' },
    openFile(file) { opened = file; },
    setViewState({ type, state, active }) {
      assert.equal(type, state.url.includes('manning.com') ? 'shakthi-web-view' : 'webviewer');
      if (type === 'webviewer') assert.equal(state.mode, 'webview');
      assert.equal(active, true);
      opened = state.url;
    },
  };
  const file = { path: 'Things to read/Books/Test.pdf' };
  const workspace = { getLeavesOfType: () => [leaf], onLayoutReady(fn) { sync = fn; }, on() {} };
  installNewTab({
    app: { workspace, vault: { getFiles: () => [file, { path: 'Things to read later/Other.pdf' }] } },
    register(fn) { cleanup = fn; }, registerEvent() {}, run: fn => fn(),
    webviewManager: new WebviewManager({ store: { data: {} } }),
  });
  sync();
  sync();
  assert.equal(actions.length, 4);
  for (const [i, host] of ['learning.oreilly.com', 'www.coursera.org', 'livebook.manning.com'].entries()) {
    await actions[i].onclick();
    assert.equal(new URL(opened).hostname, host);
  }
  await actions[3].onclick();
  assert.deepEqual(picker.getItems(), [file]);
  picker.onChooseItem(file);
  assert.equal(opened, file);
  cleanup();
  assert.ok(actions.every(action => !action.parentElement));
});
