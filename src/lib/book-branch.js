function renderBookBranch(row, options) {
  const { title, key, expanded, icon, getFolder, chapters, openIndex, addNote, openNote, video } = options;
  const doc = row.ownerDocument;
  const toggle = doc.createElement('button');
  toggle.className = 'sh-more sh-book-toggle';
  row.prepend(toggle);
  const panel = doc.createElement('div');
  panel.className = 'sh-book-notes';
  panel.id = options.id;
  toggle.setAttribute('aria-controls', panel.id);
  toggle.dataset.shakthiControl = panel.id;
  row.after(panel);

  function button(parent, glyph, label, click) {
    const el = doc.createElement('button');
    const symbol = doc.createElement('span');
    symbol.setAttribute('aria-hidden', 'true');
    icon(symbol, glyph);
    el.append(symbol, label);
    el.onclick = click;
    parent.append(el);
    return el;
  }

  function draw() {
    const open = expanded.has(key);
    toggle.title = `${open ? 'Hide' : 'Show'} notes for ${title}`;
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(open));
    icon(toggle, open ? 'chevron-down' : 'chevron-right');
    panel.hidden = !open;
    panel.replaceChildren();
    if (!open) return;
    const folder = getFolder();
    options.resources?.(panel);
    const actions = doc.createElement('div');
    actions.className = 'sh-book-actions';
    panel.append(actions);
    button(actions, 'book-open-text', folder ? 'Open index' : 'Create index', openIndex);
    button(actions, 'plus', video ? 'Video note' : 'New note', addNote);
    for (const file of chapters(folder)) {
      const name = file.path.slice(folder.length + 1, -3);
      const chapter = button(panel, 'file-text', name, event => openNote(file.path, event));
      chapter.className = 'sh-chapter';
      options.decorate?.(chapter, panel, file);
    }
    options.attachments?.(panel);
  }
  toggle.onclick = () => {
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    draw();
  };
  draw();
}

module.exports = { renderBookBranch };
