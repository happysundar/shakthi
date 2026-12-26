const { ROOT, filename } = require('./book-notes');

function findIndex(plugin, book) {
  let folder = book.folder;
  if (!folder) {
    // An existing, exactly named book folder can be previewed before linking it.
    try { folder = ROOT + '/' + filename(book.label); } catch { return null; }
  }
  const file = plugin.app.vault.getAbstractFileByPath(plugin.bookNotes.indexPath(folder));
  return file && !file.children ? file : null;
}

function renderIndex(container, options) {
  const { book, explorer, action, openIndex } = options;
  const { app, layout } = explorer.plugin;
  const file = findIndex(explorer.plugin, book);
  const open = path => layout.openNoteOrCanvasInLeftPane(path);
  function entries(files) {
    for (const note of files) {
      const link = container.createEl('button', { cls: 'sh-chapter', text: note.basename });
      link.title = note.path;
      link.dataset.shakthiControl = 'index-note-' + note.path;
      link.onclick = () => explorer.run(() => open(note.path));
    }
  }
  if (!file) {
    container.createEl('strong', { text: book.label });
    if (!book.files.length) container.createEl('small', { text: 'New notes will appear here.' });
    entries(book.files);
    action(container, 'focus-index', 'save', 'Save as Markdown', openIndex);
    return;
  }

  const { Component, MarkdownRenderer } = require('obsidian');
  const component = new Component();
  component.load();
  let disposed = false;
  const preview = container.createDiv({ cls: 'sh-index-preview markdown-rendered' });
  const linked = new Set();
  const resolve = link => app.metadataCache.getFirstLinkpathDest(link.split('#')[0], file.path);
  preview.addEventListener('click', event => {
    const anchor = event.target.closest('a.internal-link');
    if (!anchor || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const href = anchor.dataset.href || anchor.getAttribute('href') || '';
    const target = resolve(href);
    if (!book.files.some(note => note.path === target?.path)) return;
    event.preventDefault();
    event.stopPropagation();
    explorer.run(() => open(target.path));
  }, true);
  async function read() {
    const text = await app.vault.cachedRead(file);
    if (disposed) return;
    await MarkdownRenderer.render(app, text, preview, file.path, component);
    if (disposed) return;
    for (const image of preview.querySelectorAll('img[src]')) {
      const src = image.getAttribute('src');
      if (/^(?:[a-z]+:|\/)/i.test(src)) continue;
      const asset = resolve(src) || app.vault.getAbstractFileByPath(src);
      if (asset && !asset.children) image.src = app.vault.getResourcePath(asset);
    }
    for (const anchor of preview.querySelectorAll('a.internal-link')) {
      linked.add(resolve(anchor.dataset.href || anchor.getAttribute('href') || '')?.path);
    }
    const missing = book.files.filter(note => !linked.has(note.path));
    if (missing.length) {
      container.createEl('small', { text: 'Notes outside the index' });
      entries(missing);
    }
    if (!text.trim()) preview.createEl('small', { text: 'This index is empty.' });
  }
  read().catch(error => {
    if (!disposed) preview.setText('Could not display the index. ' + error.message);
  });
  action(container, 'focus-index', 'book-open-text', 'Open index', () => open(file.path));
  return () => { disposed = true; component.unload(); };
}
module.exports = { findIndex, renderIndex };
