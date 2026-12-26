const { Notice, FuzzySuggestModal } = require('obsidian');
const { embedVideo } = require('./video-import');
const { youtubeId, formatProgressText } = require('./youtube-download');
const { captureFigureBytes } = require('./image-copy');

function createDownloadToast(noteName) {
  if (typeof document === 'undefined') {
    const fn = text => new Notice(text);
    fn.close = () => {};
    return fn;
  }
  const controller = new AbortController();
  const frag = document.createDocumentFragment();
  const box = document.createElement('div');
  box.className = 'sh-dl-toast';

  const head = document.createElement('div');
  head.className = 'sh-dl-head';
  const title = document.createElement('strong');
  title.textContent = 'YouTube download · ' + noteName;
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'sh-dl-cancel';
  cancelBtn.textContent = 'Cancel';
  head.append(title, cancelBtn);

  const status = document.createElement('div');
  status.className = 'sh-dl-status';
  status.textContent = 'Connecting to YouTube…';

  const bar = document.createElement('progress');
  bar.className = 'sh-dl-bar';
  bar.max = 100;

  box.append(head, status, bar);
  frag.append(box);

  const notice = new Notice(frag, 0);
  cancelBtn.addEventListener('click', () => {
    if (controller.signal.aborted) return;
    cancelBtn.disabled = true;
    status.textContent = 'Cancelling…';
    bar.removeAttribute('value');
    controller.abort();
  });

  return {
    signal: controller.signal,
    update(state) {
      if (controller.signal.aborted) return;
      status.textContent = formatProgressText(state);
      if (Number.isFinite(state?.percent)) bar.value = state.percent;
      else bar.removeAttribute('value');
    },
    close() {
      notice.hide();
    },
  };
}

function fileReference(app, memory, source, target) {
  const file = source.file;
  if (!file) throw new Error('Open a source file first.');
  let subpath = '';
  const type = source.getViewType();
  if (type === 'pdf' || file.extension === 'pdf') {
    const page = memory.capturePdfLeafState(source.leaf)?.page;
    if (page) subpath = '#page=' + Math.floor(page);
  } else if (type === 'markdown') {
    const line = source.getMode() === 'preview' ? Math.floor(source.currentMode?.getScroll?.()) : source.editor.getCursor().line;
    const cache = app.metadataCache.getFileCache(file);
    const block = Object.values(cache?.blocks || {}).find(b => b.position.start.line <= line && line <= b.position.end.line);
    const heading = cache?.headings?.filter(h => h.position.start.line <= line).pop();
    if (block) subpath = '#^' + block.id;
    else if (heading) subpath = '#' + heading.heading;
  } else if (type === 'video') {
    const time = source.contentEl.querySelector('video')?.currentTime;
    if (Number.isFinite(time)) subpath = '#t=' + Math.floor(time);
  }
  const link = app.fileManager.generateMarkdownLink(file, target.file.path, subpath);
  return link.replace(/^!/, '');
}

function formatBlockquote(text, link) {
  const cleaned = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '';
  const lines = cleaned.split('\n').map(line => '> ' + line.trimEnd()).join('\n');
  const cite = link ? `\n> — ${link}` : '';
  return `\n${lines}${cite}\n\n`;
}

function installReferences(plugin) {
  const { app, memory } = plugin;
  const workspace = app.workspace;
  const label = 'Insert location in study note';
  const types = ['markdown', 'image', 'pdf', 'video', 'webviewer'];
  const registered = new Map();
  const refresh = () => {
    if (plugin.unloading) return;
    const views = new Set(types.flatMap(type => workspace.getLeavesOfType(type))
      .filter(l => !l.isDeferred).map(l => l.view));
    for (const [view, button] of registered) {
      if (views.has(view) && button.isConnected) continue;
      button.remove();
      registered.delete(view);
    }
    for (const view of views) {
      if (!view?.addAction || registered.has(view)) continue;
      const button = view.addAction('link', label, () => plugin.insertReference(view));
      if (view.getViewType?.() === 'webviewer') {
        view.contentEl?.querySelector('.webviewer-toolbar, .webviewer-header, .webviewer-navbar')?.append(button);
      }
      registered.set(view, button);
    }
  };
  workspace.onLayoutReady(refresh);
  plugin.registerEvent(workspace.on('layout-change', refresh));
  plugin.registerEvent(workspace.on('active-leaf-change', refresh));
  plugin.register(() => { for (const button of registered.values()) button.remove(); });

  const withNote = (source, insertInto, prompt, noticePrefix = 'Linked in ') => {
    const eligible = view => view?.file && view.editor && view.file.path !== source?.file?.path &&
      view.getMode?.() !== 'preview' && view.containerEl.isConnected;
    const choices = workspace.getLeavesOfType('markdown').map(l => l.view).filter(eligible);
    const left = memory.leftEditor();
    const insert = async target => {
      const file = target.file;
      const editor = target.editor;
      const path = file.path;
      const check = () => {
        if (plugin.unloading || !eligible(target) || target.file !== file || target.editor !== editor || file.path !== path) {
          throw new Error('The destination changed. Reopen the study note and try again.');
        }
      };
      const link = await insertInto(target, check);
      if (!link) return;
      check();
      // Keep any selected text intact.
      editor.replaceRange(link, editor.getCursor('to'));
      new Notice(noticePrefix + file.basename, 2200);
    };
    if (choices.includes(left) && left.containerEl.getClientRects().length) return insert(left);
    if (choices.length === 1) return insert(choices[0]);
    if (!choices.length) throw new Error('Open a separate study note in editing mode first.');
    const picker = new class extends FuzzySuggestModal {
      getItems() { return choices; }
      getItemText(view) { return view.file.path; }
      onChooseItem(view) { plugin.run(() => insert(view)); }
    }(app);
    picker.setPlaceholder(prompt);
    picker.open();
  };

  plugin.insertReference = source => plugin.run(async () => {
    if (source.getViewType?.() === 'webviewer') {
      source = plugin.webviewManager.readerFor(source);
      if (!source.ready) throw new Error('Wait for the web page to load.');
    }
    return withNote(source, target => source.wv ? memory.webReference(source) : fileReference(app, memory, source, target),
      'Insert link into which open note?');
  });

  plugin.quoteSelection = (source, text) => plugin.run(async () => {
    const clean = String(text || '').trim();
    if (!clean) throw new Error('Select text to quote first.');
    if (source?.getViewType?.() === 'webviewer') {
      source = plugin.webviewManager.readerFor(source);
    }
    return withNote(source || {}, async target => {
      let ref = '';
      try {
        if (source?.wv) ref = await memory.webReference(source);
        else if (source?.file) ref = fileReference(app, memory, source, target);
      } catch { /* Quote text even if link resolution fails. */ }
      return formatBlockquote(clean, ref);
    }, 'Quote selection into which open note?', 'Quoted in ');
  });

  plugin.insertFigure = (guest, hit) => plugin.run(() => withNote({}, async (target, check) => {
    let electron = null;
    try { electron = require('electron'); } catch {}
    const bytes = await captureFigureBytes(guest, hit, electron);
    check();
    const path = await memory.writeVideoImage(target.file, bytes);
    check();
    const caption = hit?.caption ? `\n*${String(hit.caption).replace(/[*_\r\n]+/g, ' ').trim()}*` : '';
    return `\n![[${path}|450]]${caption}\n`;
  }, 'Insert image into which open note?', 'Inserted image in '));

  plugin.embedVideo = (guest, selection) => plugin.run(() => withNote({}, async (target, check) => {
    const isYt = Boolean(guest && youtubeId(guest.getURL?.()));
    const progress = isYt ? createDownloadToast(target.file.basename) : null;
    try {
      return await embedVideo(
        app,
        target.file,
        guest && { guest, selection },
        check,
        progress || (text => new Notice(text)),
      );
    } finally {
      progress?.close?.();
    }
  }, 'Embed video in which open note?'));
  plugin.addCommand({
    id: 'embed-downloaded-video', name: 'Embed downloaded video in study note',
    callback: () => plugin.embedVideo(),
  });
  plugin.addCommand({
    id: 'insert-location', name: label, hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'L' }],
    checkCallback(checking) {
      const view = workspace.activeLeaf?.view;
      if (![...types, 'shakthi-web-view'].includes(view?.getViewType())) return false;
      if (!checking) plugin.insertReference(view);
      return true;
    },
  });
}

module.exports = { installReferences, fileReference, formatBlockquote };
