const path = require('node:path');
const fs = require('node:fs');
const { filename } = require('./book-notes');
const { captureDate, suggestedName, destination, saveCapture } = require('./capture-save');

function captureDialog(plugin, modal, relative, retake, { Notice, setIcon }) {
  const { app } = plugin;
  const { workspace, vault, metadataCache } = app;
  const source = vault.adapter.getFullPath(relative);
  const when = captureDate(path.basename(relative), fs.statSync(source).mtime);
  const prior = require('./capture-recovery').readSession(source);
  const active = prior.notePath ? vault.getAbstractFileByPath(prior.notePath) : workspace.getActiveFile();
  const views = () => workspace.getLeavesOfType('markdown').map(l => l.view);
  const initial = active?.extension === 'md' ? active : prior.notePath ? null : views().find(v => v.containerEl.getClientRects().length)?.file;
  const room = plugin.getActiveClassroom();
  const topics = room && 'Topic Notes/' + filename(room.name) + ' ' + filename(room.id).slice(0, 8);
  let note = initial, creating = false, custom = false, closed = false, busy = false, positions = [];
  const main = modal.contentEl;
  modal.modalEl.classList.add('sh-save-capture');
  modal.setTitle('Save recording');
  const grid = main.createDiv({ cls: 'sh-save-grid' });
  const finder = grid.createDiv({ cls: 'sh-save-finder' });
  const editor = grid.createDiv({ cls: 'sh-save-editor' });
  function button(parent, text, click, icon) {
    const b = parent.createEl('button', { attr: { type: 'button' } });
    if (icon) setIcon(b.createSpan(), icon);
    if (text) b.createSpan({ text });
    b.onclick = click;
    return b;
  }
  function field(label, type) {
    const wrap = editor.createEl('label');
    wrap.createSpan({ text: label });
    return wrap.createEl(type);
  }
  function option(select, value, label) {
    select.createEl('option', { text: label, attr: { value } });
  }
  const heading = finder.createDiv({ cls: 'sh-save-row' });
  heading.createEl('strong', { text: 'Find a note' });
  const close = button(heading, '', () => expand(false), 'x');
  close.title = 'Close note picker';
  close.setAttribute('aria-label', close.title);
  const search = finder.createEl('input', { attr: { type: 'search', placeholder: 'Search notes and folders…', 'aria-label': 'Search notes and folders' } });
  const results = finder.createDiv({ cls: 'sh-save-results' });
  button(finder, 'Create new note', () => {
    creating = true;
    newTitle.value = search.value.trim();
    note = null;
    selectNote();
    newTitle.focus();
  }, 'plus');

  const video = editor.createEl('video', { cls: 'sh-capture-video' });
  video.controls = true;
  video.preload = 'metadata';
  video.onerror = () => new Notice('Preview unavailable. Use Show in Finder to open the saved MP4.');
  video.src = vault.adapter.getResourcePath(relative);
  const tools = editor.createDiv({ cls: 'sh-save-row sh-save-tools' });
  button(tools, 'Retake', () => { modal.close(); retake(); }, 'rotate-ccw');
  const duration = tools.createEl('small', { text: 'MP4' });
  video.onloadedmetadata = () => {
    if (!Number.isFinite(video.duration)) return;
    const seconds = Math.round(video.duration);
    duration.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':') + ' · MP4';
  };
  button(tools, 'Show in Finder', () => require('electron').shell.showItemInFolder(source), 'folder-open');
  const target = editor.createDiv({ cls: 'sh-save-row sh-save-target' });
  setIcon(target.createSpan(), 'file-text');
  const summary = target.createDiv();
  const change = button(target, 'Change', () => expand(finder.hidden), 'search');
  const newTitle = field('New note title', 'input');
  const folder = field('Folder', 'select');
  if (topics) option(folder, topics, 'Topic notes · ' + room.name);
  option(folder, '', 'Vault root');
  for (const dir of vault.getAllFolders().sort((a,b) => a.path.localeCompare(b.path))) {
    if (dir.path !== topics && dir.path !== '/') option(folder, dir.path, dir.path);
  }
  if (initial?.parent?.path && initial.parent.path !== '/') folder.value = initial.parent.path;

  const nameRow = editor.createDiv({ cls: 'sh-save-row' });
  nameRow.createSpan({ text: 'Recording name' });
  button(nameRow, 'Use default', () => { custom = false; update(); });
  const slug = editor.createDiv({ cls: 'sh-save-slug' });
  const name = slug.createEl('input', { attr: { 'aria-label': 'Recording name' } });
  if (typeof prior.name === 'string') { name.value = prior.name; custom = true; }
  slug.createSpan({ text: '.mp4' });
  const location = editor.createDiv({ cls: 'sh-save-path' });
  const insert = field('Insert at', 'select');
  const status = main.createDiv({ cls: 'sh-save-status', attr: { role: 'status' } });
  const actions = main.createDiv({ cls: 'sh-capture-actions' });
  actions.createEl('small', { text: 'Later keeps the original clip.' });
  button(actions, 'Later', () => {
    modal.close();
    new Notice('Recording kept. Use “Shakthi: Choose a saved screen capture” to reopen it.');
  });
  const save = button(actions, '', submit);
  save.classList.add('mod-cta');

  function expand(open) {
    finder.hidden = !open;
    modal.modalEl.classList.toggle('sh-save-expanded', open);
    change.setAttribute('aria-expanded', String(open));
    if (open) {
      search.value = '';
      list();
      search.focus();
    } else change.focus();
  }
  function list() {
    const words = search.value.trim().toLowerCase().split(/\s+/);
    const files = vault.getMarkdownFiles().filter(file => words.every(w => file.path.toLowerCase().includes(w)));
    files.sort((a,b) => Number(b === note) - Number(a === note) || b.stat.mtime - a.stat.mtime);
    results.empty();
    if (!files.length) results.createEl('p', { text: 'No matching notes.' });
    for (const file of files.slice(0, 80)) {
      const pick = button(results, file.basename, () => { note = file; creating = false; selectNote(); });
      pick.createEl('small', { text: file.parent?.path === '/' ? 'Vault root' : file.parent?.path });
      pick.setAttribute('aria-pressed', String(note === file));
    }
    if (files.length > 80) results.createEl('small', { text: 'Showing 80 results. Type more to narrow the list.' });
  }
  function selectNote() {
    summary.empty();
    summary.createEl('small', { text: creating ? 'Create in folder' : note && note === workspace.getActiveFile() ? 'Active note' : 'Destination note' });
    summary.createEl('strong', { text: creating ? 'New note' : note?.basename || 'Choose a note' });
    summary.title = note?.path || '';
    newTitle.parentElement.hidden = folder.parentElement.hidden = !creating;
    positions = [];
    const view = views().find(v => v.file === note && v.getMode() === 'source');
    if (view) {
      const snapshot = view.editor.getValue();
      positions.push({ type: 'cursor', label: 'Current cursor', view, snapshot,
        offset: view.editor.posToOffset(view.editor.getCursor()) });
    }
    positions.push({ type: 'end', label: creating ? 'Start of new note' : 'End of note' });
    if (note) {
      positions.push({ type: 'top', label: 'Top of note' });
      const headings = metadataCache.getFileCache(note)?.headings || [];
      for (const [i, h] of headings.entries()) {
        const next = headings.slice(i+1).find(other => other.level <= h.level);
        positions.push({ type: 'heading', label: 'After ' + h.heading, start: h.position.start.line,
          heading: h.heading, end: next?.position.start.line });
      }
    }
    insert.empty();
    positions.forEach((p,i) => option(insert, String(i), p.label));
    expand(!note && !creating);
    update();
  }
  function targetPath() {
    if (note) return note.path;
    if (!creating) throw Error('Choose or create a destination note.');
    const p = (folder.value ? folder.value + '/' : '') + filename(newTitle.value) + '.md';
    if (vault.getAbstractFileByPathInsensitive(p)) throw Error('A note with this name already exists.');
    return p;
  }
  function update() {
    status.empty();
    location.empty();
    save.textContent = creating ? 'Create & embed' : 'Save & embed';
    if (!custom) name.value = suggestedName(note?.basename || newTitle.value.trim(), when);
    try {
      const target = targetPath();
      const retry = prior.notePath === target && name.value === prior.name;
      const dest = destination(target, name.value, p =>
        !(retry && path.basename(p) === prior.file) && vault.getAbstractFileByPathInsensitive(p));
      location.createDiv({ text: dest.dir + '/' });
      location.createEl('strong', { text: dest.file });
      if (dest.duplicate) location.createDiv({ text: 'Name taken. The original will stay unchanged.' });
      save.disabled = busy;
    } catch (error) {
      status.textContent = error.message;
      save.disabled = true;
    }
  }
  async function submit() {
    if (busy || save.disabled) return;
    busy = true;
    const controls = main.querySelectorAll('button,input,select');
    controls.forEach(c => c.disabled = true);
    status.textContent = 'Saving recording…';
    const check = () => { if (closed || plugin.unloading) throw Error('Save cancelled.'); };
    try {
      const notePath = targetPath();
      const position = positions[insert.selectedIndex];
      if (position.type === 'heading') {
        const text = await vault.read(note);
        position.snapshot = text;
        const lines = text.split('\n');
        position.line = lines[position.start]?.trim();
        if (!position.line?.includes(position.heading)) throw Error('The headings changed. Choose the note again.');
      }
      check();
      const topic = creating && folder.value === topics;
      if (topic && !vault.getAbstractFileByPath(topics)) await vault.createFolder(topics);
      const dest = await saveCapture({ journal: true, app, source, note, notePath, name: name.value, position, check });
      if (topic) {
        room.notePaths = [...new Set([...(room.notePaths || []), notePath])];
        try { await plugin.store.save(); }
        catch { new Notice('The note was saved but could not be added to the classroom.'); }
      }
      if (!closed) modal.close();
      await fs.promises.unlink(source).then(() => fs.promises.rm(source + '.json', { force: true })).catch(() => new Notice('The original clip also remains in captures.'));
      new Notice('Embedded ' + dest.file + ' in ' + path.basename(notePath, '.md'));
      if (!plugin.unloading && creating) plugin.explorer.refresh(true);
    } catch (error) {
      busy = false;
      controls.forEach(c => c.disabled = false);
      status.textContent = error.message;
    }
  }
  name.oninput = () => { custom = true; update(); };
  newTitle.oninput = folder.onchange = update;
  search.oninput = list;
  search.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); results.querySelector('button')?.click(); }
  };
  modal.scope.register([], 'Escape', () => {
    if (!finder.hidden && (note || creating)) expand(false);
    else if (!busy) modal.close();
    return false;
  });
  selectNote();
  return () => {
    closed = true;
    video.onloadedmetadata = video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
}
module.exports = { captureDialog };
