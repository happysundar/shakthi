const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { renderBookBranch } = require('../src/lib/book-branch');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function verify() {
  const row = document.querySelector('.sh-material');
  const title = row.querySelector('.sh-row');
  let opened = '';
  title.onclick = () => { opened = 'source'; };
  let folder;
  const expanded = new Set();
  renderBookBranch(row, {
    title: 'Hands-On Context Engineering', key: 'one', id: 'branch', expanded,
    icon: (el, name) => {
      el.innerHTML = '<svg class="svg-icon" aria-hidden="true"></svg>';
      el.dataset.icon = name;
    },
    getFolder: () => folder,
    chapters: dir => dir ? [{ path: dir + '/Chapter 1 - ' + 'Word'.repeat(18) + '.md' }] : [],
    openIndex: () => { opened = 'index'; folder = 'Books'; },
    addNote: () => { opened = 'new'; },
    openNote: value => { opened = value; },
  });
  const toggle = row.firstElementChild;
  const panel = document.getElementById('branch');
  if (!panel.hidden) throw Error('branch should start closed');
  toggle.click();
  if (panel.hidden || opened || !expanded.has('one')) throw Error('disclosure opened the source');
  panel.querySelector('button').click();
  if (opened !== 'index') throw Error('index');
  toggle.click();
  toggle.click();
  if (toggle.getAttribute('aria-expanded') !== 'true') throw Error('toggle state');
  panel.querySelector('.sh-book-actions button:last-child').click();
  if (opened !== 'new') throw Error('create chapter');
  panel.querySelector('.sh-chapter').click();
  if (!opened.startsWith('Books/Chapter 1')) throw Error('open chapter');
  for (const mode of ['light', 'dark']) {
    document.body.style.colorScheme = mode;
    for (const width of [240, 320, 440]) {
      const host = document.querySelector('.shakthi-classroom-panel');
      host.style.width = width + 'px';
      for (const el of [host, row, panel, ...document.querySelectorAll('button')]) {
        if (el.scrollWidth > el.clientWidth + 1 || !el.clientHeight) throw Error(`${width}px: ${el.className}`);
      }
    }
  }
  title.click();
  if (opened !== 'source' || panel.hidden) throw Error('title should only open source');
  document.body.dataset.result = 'passed';
}

function verifyActivity({ render, toolbarPopover }) {
  const panel = document.querySelector('.shakthi-classroom-panel');
  HTMLElement.prototype.createEl = function(tag, opts = {}) {
    const el = document.createElement(tag);
    el.className = opts.cls || '';
    el.textContent = opts.text || '';
    this.append(el);
    return el;
  };
  HTMLElement.prototype.createDiv = function(opts) { return this.createEl('div', opts); };
  HTMLElement.prototype.createSpan = function(opts) { return this.createEl('span', opts); };
  HTMLElement.prototype.addClass = function(name) { this.classList.add(name); };
  const explorer = {
    toolbarPopover, plugin: { tracker: {}, explorer: { refreshActivity() {} } }, renderTools() {},
    renderLibrary(root) { root.createDiv({ cls: 'sh-list' }); },
    refresh() { render.call(this, panel, { name: 'Reading' }); },
    run(fn) { fn(); },
  };
  explorer.refresh();
  for (const open of [false, true, false]) {
    const toggle = panel.querySelector('.sh-shortcuts [data-shakthi-control=activity]');
    if (!toggle?.clientHeight || toggle.getAttribute('aria-pressed') !== String(open)) throw Error('toolbar state');
    if (panel.querySelector('.sh-activity-pane')) throw Error('duplicate bottom row');
    if (!!panel.querySelector('.sh-calendar') !== open || !!panel.querySelector('.sh-list') === open) throw Error('wrong pane');
    const [view, gear, close] = panel.querySelectorAll('.sh-app-controls button');
    if (view.textContent !== 'View' || view.dataset.shakthiControl !== 'layout') throw Error('layout menu');
    if (view.dataset.icon !== 'columns-2' || [...panel.querySelectorAll('.sh-view-menu button')].map(b => b.dataset.icon).join() !== 'columns-2,maximize,panels-top-left') throw Error('layout icons');
    if (gear.dataset.icon !== 'settings' || close.dataset.icon !== 'x') throw Error('app icons');
    if (gear.title !== 'Preferences' || !close.title.includes('close Shakthi')) throw Error('app labels');
    for (const width of [240, 320, 480]) {
      panel.style.width = width + 'px';
      const left = gear.getBoundingClientRect();
      const right = close.getBoundingClientRect();
      if (left.top !== right.top || right.left - left.right !== 2 ||
          right.right !== gear.closest('.sh-shortcuts').getBoundingClientRect().right) throw Error('app alignment');
    }
    toggle.focus();
    toggle.click();
    if (document.activeElement.dataset.shakthiControl !== 'activity') throw Error('toolbar lost focus');
  }
}

test('rendered book controls fit the sidebar and Activity opens only from the toolbar', { skip: !fs.existsSync(chrome) }, t => {
  const Module = require('node:module');
  const load = Module._load;
  let render, toolbarPopover;
  try {
    Module._load = function(name, ...args) { return name === 'obsidian' ? {} : load.call(this, name, ...args); };
    ({ render, toolbarPopover } = require('../src/lib/explorer').ExplorerManager.prototype);
  } finally { Module._load = load; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shakthi-branch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const html = path.join(dir, 'sidebar.html');
  const styles = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
  fs.writeFileSync(html, `<style>*{box-sizing:border-box}body{--font-interface:Arial}${styles}</style>
    <div class="shakthi-classroom-panel"><div class="sh-list"><div class="sh-material">
    <button class="sh-row"><span class="shakthi-btn-icon"></span><span>Hands-On Context Engineering<small>learning.oreilly.com</small></span></button>
    <button class="sh-more">...</button></div></div></div>
    <script>${renderBookBranch};
    function prependIcon(el, icon) { el.dataset.icon = icon; } function setIcon() {} function renderCalendar(el) { el.textContent = 'December'; }
    function renderPanelTouchHistory(root) { root.createDiv({ cls: 'shakthi-touch-history' }); }
    function classroomStyle() { return { icon: 'book-open', tone: 'book', cover: null }; }
    try { (${verify})(); (${verifyActivity})({${render},${toolbarPopover}}) } catch (e) {document.body.dataset.result=e.message}</script>`);
  const output = execFileSync(chrome, ['--headless', '--no-first-run', '--disable-background-networking',
    '--user-data-dir=' + path.join(dir, 'profile'), '--dump-dom', 'file://' + html],
  { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(output.match(/data-result="([^"]+)"/)?.[1], 'passed');
});
