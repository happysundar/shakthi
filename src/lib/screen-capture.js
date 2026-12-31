const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { remember, recover } = require('./capture-recovery');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

const helper = path.join(require('node:os').homedir(), 'Library/Application Support/Shakthi/recorder');
const slate = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 9H22V19Q22 22 19 22H5Q2 22 2 19Z" fill="#00766c"/><path d="M2 9L1 5Q1 4 3 3.7L19 1Q21 .6 21 2.2L22 5.5Z" fill="#00766c"/><path d="M5 4L8 7M11 3L14 6M17 2L20 5" stroke="#ffd265" stroke-width="2.1"/><circle cx="12" cy="15.5" r="4" fill="#ffd265"/></svg>';

function ensureRecorder(target = helper, loadBundle = () => {
  try { return require('./recorder-bundle'); } catch { return null; }
}) {
  const bundle = loadBundle();
  if (!bundle?.sha256 || !bundle.files?.recorder) return false;
  const home = path.dirname(target);
  const assetsOk = Object.keys(bundle.files).every(rel =>
    fs.existsSync(rel === 'recorder' ? target : path.join(home, rel)));
  if (assetsOk) {
    try {
      const existing = fs.readFileSync(target);
      if (createHash('sha256').update(existing).digest('hex') === bundle.sha256) {
        fs.chmodSync(target, 0o755);
        return true;
      }
    } catch {}
  }
  fs.mkdirSync(home, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(home, '.install-'));
  try {
    for (const [rel, b64] of Object.entries(bundle.files)) {
      const data = zlib.brotliDecompressSync(Buffer.from(b64, 'base64'));
      if (rel === 'recorder') {
        const tmp = path.join(scratch, 'recorder');
        fs.writeFileSync(tmp, data, { mode: 0o755 });
        fs.renameSync(tmp, target);
      } else {
        const dest = path.join(home, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = path.join(scratch, path.basename(rel));
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, dest);
      }
    }
    return true;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function elapsed(seconds) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

// The helper emits complete lines, but stdout can split a line across chunks.
function runCapture(file, update, done, launch = spawn, event = () => {}) {
  const child = launch(helper, ['select', '0', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  let state = 'selecting', stdout = '', errors = '', cancelled = false;
  child.stderr.setEncoding('utf8').on('data', text => { errors = (errors + text).slice(-2000); });
  child.stdout.setEncoding('utf8').on('data', text => {
    stdout += text;
    const lines = stdout.split(/\r?\n/);
    stdout = lines.pop();
    for (const line of lines) {
      if (/^(Source |Remaining )/.test(line)) event(line);
      if (line === 'Cancelled') cancelled = true;
      if (state === 'selecting' && /^Recording \d+ \d+$/.test(line)) {
        state = 'recording';
        update(state);
      }
    }
  });
  child.on('error', error => { errors = error.code === 'ENOENT' ? 'Recorder missing. Reinstall the Shakthi recorder.' : error.message; });
  child.once('close', code => {
    state = 'closed';
    done({ cancelled, error: code === 0 ? '' : errors.trim() || 'Screen capture stopped unexpectedly.',
      warning: code === 0 ? errors.trim() : '' });
  });
  return {
    stop() {
      if (state !== 'recording') return;
      if (child.kill('SIGINT')) {
        state = 'saving';
        update(state);
      }
    },
    dispose() {
      if (state === 'selecting') child.kill('SIGTERM');
      else this.stop();
    },
  };
}

function installScreenCapture(plugin, obsidian) {
  if (process.platform !== 'darwin' || typeof document === 'undefined') return;
  const { Modal, Notice, FuzzySuggestModal } = obsidian;
  const { workspace, vault } = plugin.app;
  const directory = plugin.manifest.dir + '/captures';
  const folder = path.join(vault.adapter.getBasePath(), directory);
  const controls = new Map();
  let session, timer, started, preview, disposed = false, state = 'idle';

  let available = false;
  async function startup(attempt = 0) {
    if (disposed) return;
    try {
      ensureRecorder();
      const { stdout } = await require('node:util').promisify(execFile)(helper, ['version'], { timeout: 5000 });
      if (stdout.trim() !== '2') throw Error('Recorder update required.');
      available = true;
    } catch {
      if (!disposed) new Notice('Shakthi screen capture needs recorder version 2. Reinstall the recorder.');
      return;
    }
    if (!fs.existsSync(folder) || disposed) return;
    try {
      const result = await recover(folder, helper);
      if (disposed) return;
      if (result.recovered) new Notice('Recovered ' + result.recovered + ' recording(s). Run Shakthi → Choose a saved screen capture.', 12000);
      if (result.failed) new Notice('Some recordings could not be recovered. Originals remain in ' + directory, 12000);
      if (result.busy && attempt < 5) setTimeout(() => startup(attempt + 1), 2000);
    } catch (error) { if (!disposed) new Notice('Cannot check recordings. ' + error.message); }
  }

  function showError(message) {
    if (!message.includes('Screen & System Audio Recording')) {
      new Notice(message, 10000);
      return;
    }
    const modal = new Modal(plugin.app);
    preview = modal;
    modal.setTitle('Allow screen capture');
    modal.contentEl.createEl('p', { text: 'In System Settings, open Privacy & Security → Screen & System Audio Recording. Enable Obsidian or Shakthi Recorder, then reopen Obsidian if macOS requests it.' });
    const actions = modal.contentEl.createDiv({ cls: 'sh-capture-actions' });
    actions.createEl('button', { text: 'Cancel' }).onclick = () => modal.close();
    actions.createEl('button', { text: 'Open System Settings' }).onclick = () =>
      require('electron').shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    actions.createEl('button', { cls: 'mod-cta', text: 'Retry' }).onclick = () => { modal.close(); start(); };
    modal.onClose = () => { preview = null; };
    modal.open();
  }

  function review(name) {
    if (!fs.existsSync(path.join(folder, name))) return new Notice('That recording is no longer available.');
    preview?.close();
    const modal = new Modal(plugin.app);
    preview = modal;
    const cleanup = require('./capture-dialog').captureDialog(plugin, modal, directory + '/' + name, start, obsidian);
    modal.onClose = () => { cleanup(); preview = null; };
    modal.open();
  }

  function displayTime() {
    for (const { time } of controls.values()) time.textContent = elapsed(Math.floor((performance.now() - started) / 1000));
  }
  function paint({ root, button, label, time }) {
    root.dataset.state = state;
    const text = { idle: 'Screen capture', selecting: 'Selecting…', recording: 'Stop', saving: 'Saving…' }[state];
    label.textContent = text;
    button.setAttribute('aria-label', state === 'recording' ? 'Stop screen capture' : text);
    button.disabled = state === 'selecting' || state === 'saving';
    time.hidden = state !== 'recording';
  }
  function change(next) {
    state = next;
    clearInterval(timer);
    if (next === 'recording') {
      started = performance.now();
      displayTime();
      timer = setInterval(displayTime, 500);
    }
    controls.forEach(paint);
  }
  function start() {
    if (disposed || session) return;
    if (!available) return new Notice('Recorder unavailable. Check the Shakthi recorder installation.');
    preview?.close();
    const name = 'Capture-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0,8) + '.mp4';
    const file = path.join(folder, name);
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      const active = workspace.getActiveFile();
      const notePath = active?.extension === 'md' ? active.path : undefined;
      change('selecting');
      session = runCapture(file, next => { if (!disposed) change(next); }, result => {
        session = null;
        if (disposed) return;
        change('idle');
        if (result.cancelled) return;
        if (result.error || !fs.existsSync(file)) {
          showError(result.error || 'No recording was saved.');
          if (fs.existsSync(file + '.partial.mp4')) startup();
          return;
        }
        if (result.warning) new Notice(result.warning);
        review(name);
      }, spawn, line => {
        if (line.startsWith('Source ')) {
          try { remember(file, { bundle: line.slice(7), notePath, started: Date.now() }); }
          catch { if (!disposed) new Notice('Could not remember the destination for this recording.'); }
        } else if (!disposed) new Notice('Low disk space. About ' + line.slice(10) + ' seconds of recording left.', 12000);
      });
    } catch (error) {
      change('idle');
      new Notice('Cannot start screen capture. ' + error.message);
    }
  }
  function toggle() {
    if (session) session.stop();
    else start();
  }

  function mount(doc) {
    if (disposed || controls.has(doc)) return;
    const root = doc.createElement('div');
    root.className = 'sh-capture';
    const time = doc.createElement('span');
    time.className = 'sh-capture-time';
    const button = doc.createElement('button');
    button.type = 'button';
    button.innerHTML = slate;
    const label = doc.createElement('span');
    button.append(label);
    button.onclick = toggle;
    const mark = button.querySelector('svg').cloneNode(true);
    mark.classList.add('sh-capture-mark');
    root.append(mark, time, button);
    function position() {
      if (root.isConnected && root.parentElement.querySelector('.sidebar-toggle-button.mod-right') &&
          root.nextSibling?.matches?.('.workspace-tab-header-tab-list, .sidebar-toggle-button.mod-right')) return;
      const toggle = doc.querySelector('.sidebar-toggle-button.mod-right');
      const header = toggle?.parentElement || doc.querySelector('.workspace-split.mod-root .workspace-tab-header-container');
      if (!header) return;
      const before = header.querySelector('.workspace-tab-header-tab-list') || toggle;
      if (root.parentElement !== header || root.nextSibling !== before) header.insertBefore(root, before);
    }
    const observer = new doc.defaultView.MutationObserver(records => {
      if (!root.isConnected || records.some(record => record.target === root.parentElement ||
          [...record.addedNodes].some(node => node.matches?.('.sidebar-toggle-button.mod-right')))) position();
    });
    observer.observe(doc.body, { childList: true, subtree: true });
    const control = { root, button, label, time, observer };
    controls.set(doc, control);
    paint(control);
    if (state === 'recording') displayTime();
    position();
  }
  function unmount(doc) {
    const control = controls.get(doc);
    control?.observer.disconnect();
    control?.root.remove();
    controls.delete(doc);
  }
  plugin.addCommand({ id: 'screen-capture', name: 'Start or stop screen capture', callback: toggle });
  function pending() {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder, { withFileTypes: true })
      .filter(entry => entry.isFile() && !entry.name.endsWith('.partial.mp4') && /^Capture-.*\.mp4$/.test(entry.name))
      .map(entry => entry.name).sort().reverse();
  }
  plugin.addCommand({ id: 'review-screen-capture', name: 'Review latest screen capture', callback: () => {
    const name = pending()[0];
    if (name) review(name);
    else new Notice('No saved screen captures yet.');
  } });
  plugin.addCommand({ id: 'choose-screen-capture', name: 'Choose a saved screen capture', callback: () => {
    const names = pending();
    if (!names.length) return new Notice('No saved screen captures yet.');
    const { captureDate } = require('./capture-save');
    const picker = new class extends FuzzySuggestModal {
      getItems() { return names; }
      getItemText(name) {
        const date = captureDate(name, 0);
        return date.toLocaleString() + ' · ' + name.slice(-12, -4);
      }
      onChooseItem(name) { if (!disposed) review(name); }
    }(plugin.app);
    picker.setPlaceholder('Find a capture by date or time');
    picker.open();
  } });
  workspace.onLayoutReady(() => {
    startup();
    mount(document);
    workspace.iterateAllLeaves(leaf => mount(leaf.view.containerEl.ownerDocument));
  });
  plugin.registerEvent(workspace.on('window-open', (_, win) => mount(win.document)));
  plugin.registerEvent(workspace.on('window-close', (_, win) => unmount(win.document)));
  plugin.register(() => {
    disposed = true;
    clearInterval(timer);
    session?.dispose();
    preview?.close();
    for (const doc of controls.keys()) unmount(doc);
  });
}
module.exports = { installScreenCapture, elapsed, runCapture, ensureRecorder };
