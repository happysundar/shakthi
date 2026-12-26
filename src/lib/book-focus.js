function bookFormats(book) {
  const formats = new Map();
  for (const source of [book, ...book.extras]) {
    if (source.pdf) {
      formats.set('PDF', 'file-text');
      continue;
    }
    const { hostname, pathname } = new URL(source.url);
    if (source.video && (/(^|\.)youtube\.com$/.test(hostname) || hostname === 'youtu.be')) {
      formats.set('Video', 'circle-play');
      continue;
    }
    let label = 'Website · ' + hostname;
    if (hostname === 'livebook.manning.com' && pathname.startsWith('/book/')) label = 'Manning online';
    if (hostname === 'learning.oreilly.com' && pathname.startsWith('/library/view/')) label = "O'Reilly online";
    formats.set(label, 'globe');
  }
  return [...formats];
}

function renderBookFormats(meta, book, setIcon) {
  meta.replaceChildren();
  meta.classList.add('sh-book-formats');
  bookFormats(book).forEach(([label, icon]) => {
    const group = meta.createSpan();
    setIcon(group.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
    group.createSpan({ text: label });
  });
}

function renderBookFocus(parent, options) {
  const { book, explorer, library, prefix, action, addNote, openIndex, renderExtras } = options;
  const { app, layout } = explorer.plugin;
  const tabs = parent.createDiv({ cls: 'sh-focus-tabs', attr: { role: 'tablist', 'aria-label': book.label } });
  const labels = ['Notes', 'Resources', 'Index'];
  const buttons = labels.map((label, i) => {
    const button = tabs.createEl('button', { text: label, attr: {
      role: 'tab', id: prefix + '-tab-' + i, 'aria-controls': prefix + '-body-' + i,
    } });
    button.dataset.shakthiControl = 'focus-tab-' + i;
    button.onclick = () => select(i, true);
    button.onkeydown = event => {
      const next = { ArrowRight: (i + 1) % 3, ArrowLeft: (i + 2) % 3, Home: 0, End: 2 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      select(next, true);
    };
    return button;
  });
  const panes = labels.map((_, i) => parent.createDiv({ cls: 'sh-focus-pane sh-book-notes', attr: {
    role: 'tabpanel', id: prefix + '-body-' + i, 'aria-labelledby': prefix + '-tab-' + i,
  } }));
  function select(i, focus) {
    explorer.bookTab = i;
    const panel = options.panel;
    panel.disposeIndex?.();
    panel.disposeIndex = null;
    panes[2].replaceChildren();
    if (i === 2) panel.disposeIndex = require('./book-index').renderIndex(panes[2], options);
    buttons.forEach((button, index) => {
      button.tabIndex = index === i ? 0 : -1;
      button.setAttribute('aria-selected', String(index === i));
      panes[index].hidden = index !== i;
    });
    if (focus) buttons[i].focus();
  }
  select(explorer.bookTab ?? 0, false);
  const [chapters, extras] = panes;
  if (book.parts) require('./pdf-chapters').renderParts(chapters, explorer, explorer.plugin.getActiveClassroom(), book, require('obsidian').setIcon);
  const active = app.workspace?.getActiveFile?.()?.path;
  const current = book.files.some(f => f.path === active) ? active : explorer.currentChapter;
  for (const file of book.files) {
    const button = chapters.createEl('button', { cls: 'sh-chapter' });
    const match = /^chapter\s+(\d+)\b[\s.·:–—-]*(.+)$/i.exec(file.basename);
    if (match) button.createSpan({ cls: 'sh-chapter-number', text: match[1].padStart(2, '0') });
    button.createEl('span', { cls: 'sh-chapter-label', text: match?.[2] || file.basename });
    button.title = file.basename;
    if (current === file.path) button.setAttribute('aria-current', 'page');
    button.onclick = () => explorer.run(async () => {
      await layout.openNoteOrCanvasInLeftPane(file.path);
      explorer.currentChapter = file.path;
      chapters.querySelector('[aria-current]')?.removeAttribute('aria-current');
      button.setAttribute('aria-current', 'page');
    });
    library.decorate(book, button, chapters, file);
  }
  if (!book.files.length && !book.parts?.length) chapters.createEl('small', { text: 'No notes yet.' });
  action(chapters, 'focus-new', 'plus', 'New note', addNote);
  renderExtras(extras);
  if (!extras.childElementCount) extras.createEl('small', { text: 'No resources yet.' });
  action(extras, 'focus-add', 'plus', 'Add resource', () => library.addSupplement(book));

}

module.exports = { renderBookFocus, bookFormats, renderBookFormats };
