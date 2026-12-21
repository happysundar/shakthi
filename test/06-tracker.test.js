const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StudyTracker, upsertStudyLogSection } = require('../src/lib/tracker');
const { ShakthiStore } = require('../src/lib/store');

const day = '2026-12-20';
const morning = new Date(2026, 11, 20, 9);

function setup(t, { config, configDir = '.obsidian', now = morning } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now });
  const files = new Map();
  if (config) files.set(configDir + '/daily-notes.json', JSON.stringify(config));
  const folders = new Set();
  const listeners = new Map();
  const leafEvent = {};
  const workspace = {
    containerEl: {
      addEventListener(event, callback) { listeners.set(event, callback); },
      removeEventListener(event, callback, capture) {
        assert.equal(listeners.get(event), callback);
        assert.equal(capture, true);
        listeners.delete(event);
      },
    },
    on(event, callback) {
      listeners.set(event, callback);
      return leafEvent;
    },
    offref(ref) {
      assert.equal(ref, leafEvent);
      listeners.delete('active-leaf-change');
    },
  };
  const vault = {
    configDir,
    getAbstractFileByPath: path => files.has(path) || folders.has(path) ? { path } : null,
    createFolder: async path => { folders.add(path); },
    create: async (path, content) => { files.set(path, content); },
    process: async ({ path }, update) => { files.set(path, update(files.get(path))); },
    adapter: { exists: async path => files.has(path), read: async path => files.get(path) },
  };
  const saved = [];
  const plugin = {
    app: { workspace, vault },
    webviewManager: { isAnyVideoPlaying: () => false },
    getActiveClassroom: () => plugin.store.getClassroom(plugin.store.data.activeClassroomId),
    saveData: async data => { saved.push(data); },
  };
  plugin.store = new ShakthiStore(plugin);
  const { normalizeClassroom } = require('../src/lib/store');
  plugin.store.data.classrooms = [
    normalizeClassroom({ id: 'learning', name: 'Learning' }),
    normalizeClassroom({ id: 'ai-ml', name: 'AI / ML' }),
  ];
  plugin.store.data.activeClassroomId = 'learning';
  const tracker = new StudyTracker(plugin);
  t.after(async () => {
    tracker.stop();
    await tracker.pendingSync;
  });
  return { tracker, plugin, files, folders, saved, listeners };
}

test('ticks only with an active classroom and pauses at exactly three minutes unless a video plays', async t => {
  const { tracker, plugin, listeners } = setup(t);
  tracker.start();
  tracker.start();
  assert.deepEqual([...listeners.keys()], ['keydown', 'mousedown', 'wheel', 'touchstart', 'active-leaf-change']);
  t.mock.timers.tick(1000);
  assert.equal(tracker.getTodaySeconds('learning'), 1);
  t.mock.timers.setTime(+morning + 180_000);
  assert.equal(tracker.isStudying(), false);
  tracker.tick();
  assert.equal(tracker.getTodaySeconds('learning'), 1);
  plugin.webviewManager.isAnyVideoPlaying = () => true;
  tracker.tick();
  assert.equal(tracker.getTodaySeconds('learning'), 2);
  plugin.webviewManager.isAnyVideoPlaying = () => false;
  for (const activity of [...listeners.values(), tracker.recordActivity]) {
    t.mock.timers.setTime(Date.now() + 180_000);
    assert.equal(tracker.isStudying(), false);
    activity();
    assert.equal(tracker.isStudying(), true);
  }
  plugin.store.data.activeClassroomId = null;
  tracker.tick();
  assert.equal(tracker.isStudying(), false);
  assert.equal(tracker.getTodaySeconds('learning'), 2);
  tracker.stop();
  tracker.stop();
  assert.equal(listeners.size, 0);
  t.mock.timers.tick(1000);
  assert.equal(tracker.getTodaySeconds('learning'), 2);
});

test('syncs after 60 accrued seconds, on classroom exit, and across local midnight', async t => {
  const { tracker, plugin, files, saved } = setup(t, { now: new Date(2026, 11, 20, 23, 58) });
  tracker.start();
  for (let index = 0; index < 59; index++) t.mock.timers.tick(1000);
  assert.equal(saved.length, 0);
  t.mock.timers.tick(1000);
  await tracker.pendingSync;
  assert.match(files.get('daily/' + day + '.md'), /Learning — 1m 0s/);
  t.mock.timers.tick(1000);
  t.mock.timers.setTime(+new Date(2026, 11, 21));
  tracker.tick();
  await tracker.pendingSync;
  assert.match(files.get('daily/' + day + '.md'), /Learning — 1m 1s/);
  assert.equal(tracker.getTodaySeconds('learning'), 1);
  plugin.store.data.activeClassroomId = 'ai-ml';
  tracker.tick();
  await tracker.pendingSync;
  assert.match(files.get('daily/2026-12-21.md'), /Learning — 0m 1s/);
  assert.match(files.get('daily/2026-12-21.md'), /AI \/ ML — 0m 1s/);
});

test('merges independent session counters through ShakthiStore without duplicating shared history', async t => {
  const { tracker, plugin, saved } = setup(t);
  plugin.store.data.studyStats = { [day]: { learning: 7 } };
  tracker.tick();
  const remote = { ...plugin, store: new ShakthiStore(plugin) };
  remote.store.data = structuredClone(plugin.store.data);
  remote.getActiveClassroom = () => remote.store.getClassroom('learning');
  const remoteTracker = new StudyTracker(remote);
  remoteTracker.tick();
  remoteTracker.tick();
  tracker.tick();
  plugin.store.mergeExternalData(remote.store.data);
  plugin.store.mergeExternalData(remote.store.data);
  assert.equal(tracker.getTodaySeconds('learning'), 11);
  await tracker.syncToDailyNote();
  assert.equal(saved.at(-1).studyStats[day].learning.seconds, 11);
  assert.equal(Object.values(saved.at(-1).studyStats[day].learning.sessions).length, 2);
});

function makeElement(ownerDocument = {}) {
  const children = [];
  const classes = new Set();
  const makeChild = (tag, options) => {
    const child = makeElement(ownerDocument);
    Object.assign(child, { tag, options });
    children.push(child);
    return child;
  };
  return {
    children, classes, ownerDocument, dataset: {}, style: {}, attrs: {},
    classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) },
    createDiv: options => makeChild('div', options),
    createSpan: options => makeChild('span', options),
    createEl: makeChild,
    setAttribute(name, value) { this.attrs[name] = value; },
  };
}

test('renders live status and minutes and persists goal edits using the current classroom', async t => {
  const { tracker, plugin, files } = setup(t);
  const classroom = plugin.getActiveClassroom();
  classroom.dailyGoal.targetMinutes = 15;
  plugin.store.data.studyStats = { [day]: { learning: { seconds: 59 } } };
  const bar = tracker.renderStudyBar(makeElement(), classroom);
  const [dot, badge, checkbox, input] = bar.children;
  assert.equal(badge.textContent, '0 / 15 min');
  assert.ok(dot.classes.has('is-studying'));
  tracker.tick();
  assert.equal(badge.textContent, '1 / 15 min');
  t.mock.timers.setTime(+morning + 180_000);
  tracker.tick();
  assert.ok(dot.classes.has('is-idle'));
  assert.equal(dot.classes.has('is-studying'), false);

  plugin.store.mergeExternalData({ classrooms: [classroom] });
  assert.notEqual(plugin.getActiveClassroom(), classroom);
  input.value = 'Read *Chapter 2*\nThen annotate';
  input.onchange();
  checkbox.checked = true;
  checkbox.onchange();
  await tracker.pendingSync;
  assert.equal(plugin.getActiveClassroom().dailyGoal.completedDate, day);
  assert.match(files.get('daily/' + day + '.md'), /- \[x\] Learning — 1m 0s \/ 15m — Read \\\*Chapter 2\\\* Then annotate/);
  checkbox.checked = false;
  checkbox.onchange();
  await tracker.pendingSync;
  assert.equal(plugin.getActiveClassroom().dailyGoal.completedDate, null);
  assert.match(files.get('daily/' + day + '.md'), /- \[ \] Learning/);
});

test('honors the configured daily note folder and date format', async t => {
  const { tracker, files, folders } = setup(t, {
    configDir: '.custom',
    config: { folder: 'Journal/Study', format: 'YYYY/MM/DD' },
  });
  const priorMoment = globalThis.moment;
  globalThis.moment = (key, source) => ({
    format(format) {
      assert.equal(source, 'YYYY-MM-DD');
      assert.equal(format, 'YYYY/MM/DD');
      return key.replaceAll('-', '/');
    },
  });
  try {
    tracker.tick();
    await tracker.syncToDailyNote();
    const path = 'Journal/Study/2026/12/20.md';
    assert.ok(folders.has('Journal/Study/2026/12'));
    files.set(path, '# Journal\n\nExisting text.\n');
    await tracker.syncToDailyNote();
    assert.match(files.get(path), /^# Journal\n\nExisting text\.\n\n## Shakthi Study Log/);
  } finally {
    if (priorMoment === undefined) delete globalThis.moment;
    else globalThis.moment = priorMoment;
  }
});

test('a failed note write can be retried without counting study time twice', async t => {
  const { tracker, plugin, files } = setup(t);
  tracker.tick();
  const vault = plugin.app.vault;
  const create = vault.create;
  vault.create = async () => { throw new Error('Vault write failed'); };
  await assert.rejects(tracker.syncToDailyNote(), /Vault write failed/);
  vault.create = create;
  await tracker.syncToDailyNote();
  assert.equal(tracker.getTodaySeconds('learning'), 1);
  assert.match(files.get('daily/' + day + '.md'), /Learning — 0m 1s/);
});

test('replaces only the study section and ignores headings in frontmatter and code fences', () => {
  const prefix = '\uFEFF---\r\n## Shakthi Study Log\r\n---\r\n\r\n```md\r\n## Shakthi Study Log\r\n```\r\n\r\n';
  const suffix = '\r\n\r\n## Reflections\r\n\r\nKeep this.\r\n';
  const original = prefix + '## Shakthi Study Log\r\n\r\n- old\r\n### Old subsection' + suffix;
  const updated = upsertStudyLogSection(original, ['- new']);
  assert.equal(updated, prefix + '## Shakthi Study Log\r\n\r\n- new' + suffix);
  assert.equal(upsertStudyLogSection(updated, ['- new']), updated);
  const setext = '\n\nReflections\n-----------\nKeep this.\n';
  assert.equal(upsertStudyLogSection('## Shakthi Study Log\n\n- old' + setext, ['- new']),
    '## Shakthi Study Log\n\n- new' + setext);
  assert.equal(upsertStudyLogSection('A note with no final newline', ['- item']),
    'A note with no final newline\n\n## Shakthi Study Log\n\n- item\n');
});

test('calendar separates viewed notes from edits, skips unrelated files and preserves daily totals', async t => {
  const { tracker, plugin, saved } = setup(t);
  const { monthSummary } = require('../src/lib/history');
  const room = plugin.getActiveClassroom();
  room.folderPaths = ['Books'];
  const view = { file: { path: 'Books/Chapter 3 - MCP.md' } };
  plugin.app.workspace.activeLeaf = { view };
  plugin.store.data.studyStats = { [day]: { learning: 1200 } };
  tracker.tick();
  const summary = () => monthSummary(tracker, room.id, '2026-12', day);
  assert.equal(summary().total, 1201);
  assert.equal(summary().days[19].items[0].edited, undefined);
  tracker.noteEdited(view.file.path);
  tracker.noteEdited(view.file.path);
  tracker.noteEdited('Other/Unrelated.md');
  view.file.path = 'Other/Unrelated.md';
  tracker.tick();
  await tracker.syncToDailyNote();
  plugin.store.mergeExternalData(saved.at(-1));
  const report = summary();
  assert.equal(report.total, 1201);
  assert.equal(report.days[19].items.length, 1);
  assert.equal(report.days[19].items[0].title, 'Chapter 3 - MCP');
  assert.ok(report.days[19].items[0].edited);
  assert.equal(Object.keys(report.days[19].entry.blocks).length, 1);
  assert.equal(monthSummary(tracker, 'ai-ml', '2026-12', day).total, 0);
});

test('month navigation handles leap days, cross-month streaks and weekly totals', t => {
  const { tracker, plugin } = setup(t);
  const { monthSummary } = require('../src/lib/history');
  plugin.store.data.studyStats = {
    '2024-01-31': { learning: 60 }, '2024-02-01': { learning: 50 }, '2024-02-02': { learning: 61 },
  };
  const report = monthSummary(tracker, 'learning', '2024-02', '2024-02-03');
  assert.equal(report.streak, 3);
  assert.equal(report.total, 111);
  assert.equal(report.count, 2);
  assert.equal(report.weeks[0], 111);
  assert.equal(report.days.length, 29);
  assert.equal(report.offset, 3);
});

test('corrected time survives stale sync and counts new seconds after reset', async t => {
  const { tracker, plugin, files } = setup(t);
  tracker.start();
  t.mock.timers.tick(5000);
  await tracker.correctTime(day, 'learning', 120);
  const old = structuredClone(plugin.store.data);
  assert.match(files.get('daily/' + day + '.md'), /2m 0s/);
  await tracker.correctTime(day, 'learning', 0);
  plugin.store.mergeExternalData(old);
  assert.equal(tracker.getTodaySeconds('learning'), 0);
  t.mock.timers.tick(1000);
  assert.equal(tracker.getTodaySeconds('learning'), 1);
  const past = '2026-12-19';
  plugin.store.data.studyStats[past] = { learning: 500 };
  await tracker.correctTime(past, 'learning', 60);
  assert.match(files.get('daily/' + past + '.md'), /1m 0s/);
  await tracker.correctTime(past, 'learning', 0);
  assert.doesNotMatch(files.get('daily/' + past + '.md'), /1m 0s/);
});
