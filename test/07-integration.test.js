const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Module = require('node:module');

const root = path.resolve(__dirname, '..');
const build = () => execFileSync(process.execPath, ['scripts/build.js'], { cwd: root });

test('compiled plugin wires managers, registers a browser view, reloads Sync data, and stops', async () => {
  class Plugin {
    constructor(app) {
      this.app = app;
      this.manifest = { id: 'shakthi' };
      this.cleanup = [];
      this.ready = [];
    }

    loadData() { return this.data; }
    register = callback => this.cleanup.push(callback);
    registerEvent() {}
    registerView(type, create) { this.view = { type, create }; }
    registerMarkdownPostProcessor() {}
    addSettingTab(tab) { this.settings = tab; }
    addCommand() {}
    addRibbonIcon(icon, name, click) {
      (this.shortcuts ||= []).push({ icon, name, click });
      return { remove() {}, classList: { toggle() {} } }; }
  }

  build();
  const original = Module._load;
  Module._load = function (id, ...args) {
    if (id === 'obsidian') return { Plugin, ItemView: class {}, PluginSettingTab: class {} };
    return original.call(this, id, ...args);
  };
  let Shakthi;
  try {
    Shakthi = require('../dist/main');
  } finally {
    Module._load = original;
  }
  const workspace = { on() {}, offref() {}, getLeavesOfType: () => [] };
  const plugin = new Shakthi({ workspace, vault: { on() {} } });
  workspace.onLayoutReady = callback => plugin.ready.push(callback);
  plugin.data = { classrooms: [], studyStats: { today: { local: 3 } } };
  try {
    await plugin.onload();
    for (const callback of plugin.ready) callback();
    assert.equal(plugin.view.type, 'shakthi-web-view');
    assert.equal(plugin.settings.plugin, plugin);
    assert.deepEqual(
      ['store', 'explorer', 'layout', 'webviewManager', 'memory', 'paper', 'tracker'].map(key =>
        plugin[key].constructor.name),
      ['ShakthiStore', 'ExplorerManager', 'LayoutManager', 'WebviewManager', 'PositionMemory', 'PaperManager', 'StudyTracker'],
    );
    plugin.data = { classrooms: [{ id: 'sync', name: 'Synced classroom' }], studyStats: { today: { remote: 4 } } };
    await plugin.onExternalSettingsChange();
    assert.deepEqual(plugin.shortcuts.map(({ icon, name }) => [icon, name]), [['shakthi-trident', 'Shakthi']]);
    let opened = false;
    plugin.explorer.showClassrooms = () => { opened = true; };
    await plugin.shortcuts[0].click();
    assert.ok(opened);
    assert.equal(plugin.store.getClassroom('sync').name, 'Synced classroom');
    assert.deepEqual(plugin.store.data.studyStats.today, { local: 3, remote: 4 });
  } finally {
    plugin.onunload();
    for (const callback of plugin.cleanup) callback();
  }
  assert.equal(plugin.layout.running, false);
  assert.equal(plugin.tracker.interval, null);
});

test('deploy migrates a fixture, changes startup settings, and preserves existing state byte for byte', t => {
  build();
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'shakthi-vault-'));
  t.after(() => fs.rmSync(vault, { force: true, recursive: true }));
  const config = path.join(vault, '.obsidian');
  const write = (relative, value) => {
    const file = path.join(config, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  const read = relative => JSON.parse(fs.readFileSync(path.join(config, relative), 'utf8'));
  write('community-plugins.json', ['focus-modes', 'other']);
  write('plugins/lazy-plugins/data.json', { desktop: { plugins: { other: { startupType: 'long' } } } });
  write('plugins/focus-modes/data.json', { presets: [{ id: 'legacy-learning', name: 'Learning', folderPaths: ['Courses'] }] });
  const install = () => execFileSync(process.execPath, ['scripts/deploy.js'], {
    cwd: root, env: { ...process.env, OBSIDIAN_VAULT: vault },
  });
  install();
  const deployed = path.join(config, 'plugins', 'shakthi');
  assert.deepEqual(fs.readdirSync(deployed).sort(), ['data.json', 'main.js', 'manifest.json', 'styles.css']);
  assert.deepEqual(fs.readFileSync(path.join(deployed, 'main.js')), fs.readFileSync(path.join(root, 'dist/main.js')));
  assert.deepEqual(read('community-plugins.json'), ['other', 'shakthi']);
  const lazy = read('plugins/lazy-plugins/data.json');
  assert.equal(lazy.desktop.plugins.shakthi.startupType, 'instant');
  assert.equal(lazy.desktop.plugins['focus-modes'].startupType, 'disabled');
  assert.equal(lazy.desktop.plugins.other.startupType, 'long');
  assert.equal(read('themes/shakthi/manifest.json').name, 'shakthi');
  const css = fs.readFileSync(path.join(config, 'themes/shakthi/theme.css'), 'utf8');
  assert.equal(css.match(/data:font\/woff2/g).length, 3);
  assert.match(css, /data:image\/png;base64/);
  const migrated = read('plugins/shakthi/data.json');
  assert.deepEqual(migrated.classrooms.map(classroom => classroom.name), ['Learning']);
  assert.deepEqual(migrated.classrooms.find(classroom => classroom.id === 'legacy-learning').folderPaths, ['Courses']);
  const dataFile = path.join(deployed, 'data.json');
  const existing = JSON.stringify({ classrooms: [], siteLogins: [], studyStats: { today: { old: 5 } } });
  fs.writeFileSync(dataFile, existing);
  install();
  assert.equal(fs.readFileSync(dataFile, 'utf8'), existing);
});
