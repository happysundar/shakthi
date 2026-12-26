const { filename } = require('./book-notes');

function sectionRange(editor, headings) {
  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  if (editor.somethingSelected()) return { from, to };
  const current = headings?.filter(h => h.position.start.line <= from.line).at(-1);
  if (!current) throw Error('Select text or place the cursor under a heading.');
  const start = current.position.start.line;
  const next = headings.find(h => h.position.start.line > start && h.level <= current.level);
  const last = next ? next.position.start.line - 1 : editor.lastLine();
  return { from: { line: start, ch: 0 }, to: { line: last, ch: editor.getLine(last).length } };
}

function topicDialog(plugin, room, context) {
  const { Modal, Setting } = require('obsidian');
  const { app, store, explorer } = plugin;
  const modal = new Modal(app);
  let closed = false;
  modal.onClose = () => { closed = true; };
  modal.setTitle(context ? 'Extract to topic note' : 'New topic note');
  const form = modal.contentEl.createEl('form');
  const input = form.createEl('input', { attr: { required: '', 'aria-label': 'Topic title', placeholder: 'Topic title' } });
  input.style.width = '100%';
  input.value = context?.body.match(/^#{1,6}\s+(.+)/)?.[1] || '';
  if (context) form.createEl('p', { text: 'Replace this section with an embed of the new topic note.' });
  const status = form.createDiv({ attr: { role: 'status' } });
  const actions = new Setting(form);
  actions.addButton(b => {
    b.buttonEl.type = 'button';
    b.setButtonText('Cancel').onClick(() => modal.close());
  });
  let busy = false;
  async function submit(event) {
    event?.preventDefault();
    if (busy) return;
    busy = true;
    let created;
    try {
      const title = filename(input.value);
      const dir = 'Topic Notes/' + filename(room.name) + ' ' + filename(room.id).slice(0, 8);
      const path = dir + '/' + title + '.md';
      const check = () => {
        if (closed) throw Error('Extraction cancelled.');
        if (plugin.getActiveClassroom() !== room || store.getClassroom(room.id) !== room)
          throw Error('Classroom changed. Try again.');
        if (context && (context.view.file !== context.file || context.view.editor !== context.editor ||
            context.editor.getValue() !== context.original || context.view.containerEl?.isConnected === false))
          throw Error('The chapter changed. Select the section again.');
      };
      check();
      if (app.vault.getAbstractFileByPath(path)) throw Error('That topic already exists. Choose another title.');
      if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
      check();
      created = await app.vault.create(path, context?.body || '# ' + title + '\n\n');
      check();
      const previous = room.notePaths;
      room.notePaths = [...new Set([...previous, path])];
      try { await store.save(); } catch (error) { room.notePaths = previous; throw error; }
      check();
      if (context) {
        if (app.vault.getAbstractFileByPath(path) !== created || await app.vault.cachedRead(created) !== context.body)
          throw Error('The topic changed. The chapter was left intact.');
        check();
        const link = app.fileManager.generateMarkdownLink(created, context.file.path);
        context.editor.replaceRange('!' + link + (context.body.match(/\n+$/)?.[0] || ''), context.from, context.to);
      }
      modal.close();
      explorer.closedGroups.delete('Topic notes');
      explorer.refresh(true);
      if (!context) plugin.run(() => plugin.layout.openNoteOrCanvasInLeftPane(path));
    } catch (error) {
      status.textContent = (created ? 'Topic saved at ' + created.path + '. ' : '') + error.message;
      busy = false;
    }
  }
  actions.addButton(b => {
    b.buttonEl.type = 'submit';
    b.setButtonText(context ? 'Extract and embed' : 'Create topic').setCta();
  });
  form.onsubmit = submit;
  modal.open();
  input.focus();
}

function installTopics(plugin) {
  const { workspace, metadataCache } = plugin.app;
  function inStudyNote(room, path) {
    if (!room || !path) return false;
    if (plugin.bookNotes.chapterFolders(room).some(dir => path.startsWith(dir + '/') &&
        path !== plugin.bookNotes.indexPath(dir))) return true;
    for (const site of room.websites || []) {
      if (!site.course) continue;
      const folder = site.course.folder;
      if (folder && path.startsWith(folder + '/') && path.toLowerCase() !== folder.toLowerCase() + '/index.md') return true;
      if ((site.course.items || []).some(item => item.note === path)) return true;
    }
    return false;
  }
  function available(view) {
    const room = plugin.getActiveClassroom();
    return Boolean(room && view?.file && inStudyNote(room, view.file.path));
  }
  function extract(editor, view) {
    plugin.run(async () => {
      const file = view.file;
      const original = editor.getValue();
      const room = plugin.getActiveClassroom();
      const cache = metadataCache.getFileCache(file);
      if (!editor.somethingSelected() && (await plugin.app.vault.cachedRead(file) !== original ||
          editor.getValue() !== original || view.file !== file))
        throw Error('The chapter is still changing. Select the text to extract.');
      if (!room || plugin.getActiveClassroom() !== room || !available(view))
        throw Error('Classroom changed. Try again.');
      const { from, to } = sectionRange(editor, cache?.headings);
      const body = editor.getRange(from, to);
      if (!body.trim() || (!editor.somethingSelected() && !/^#{1,6}\s/.test(body)))
        throw Error('Select the section to extract.');
      if (cache?.frontmatterPosition && from.line <= cache.frontmatterPosition.end.line)
        throw Error('Select a section below the note properties.');
      topicDialog(plugin, room, { editor, view, file, original, body, from, to });
    });
  }
  plugin.addCommand({ id: 'extract-topic', name: 'Extract section to topic note', editorCheckCallback(check, editor, view) {
    if (!available(view)) return false;
    if (!check) extract(editor, view);
    return true;
  } });
  plugin.registerEvent(workspace.on('editor-menu', (menu, editor, view) => {
    if (available(view)) menu.addItem(item => item.setTitle('Extract to topic note…').setIcon('network')
      .onClick(() => extract(editor, view)));
  }));
  if (!metadataCache?.on) return;
  const references = new WeakMap();
  plugin.registerEvent(metadataCache.on('changed', (file, _, cache) => {
    const room = plugin.getActiveClassroom();
    if (!room || !inStudyNote(room, file.path)) return;
    const signature = JSON.stringify([cache?.links?.map(r => r.link), cache?.embeds?.map(r => r.link)]);
    if (references.get(file) === signature) return;
    references.set(file, signature);
    plugin.explorer.refresh(true);
  }));
}
module.exports = { topicDialog, installTopics, sectionRange };
