function titleFor(path) {
  return path.split('/').pop().replace(/\.(pdf|md)$/i, '').replaceAll('_', ' ');
}

function suggestedNote(pdf, notes) {
  const normalize = path => titleFor(path).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const matches = notes.filter(note => normalize(note) === normalize(pdf));
  return matches.length === 1 ? matches[0] : '';
}

function chapterLibrary(room, active, books) {
  const parents = new Set(books.filter(b => b.pdf && room.pdfChapters?.[b.pdf]?.length).map(b => b.pdf));
  const children = new Set();
  const notes = new Set();
  for (const book of books) {
    if (!parents.has(book.pdf)) continue;
    book.parts = [];
    for (const part of room.pdfChapters[book.pdf]) {
      const pdf = active.pdfPaths.includes(part.pdf) && !parents.has(part.pdf) ? part.pdf : '';
      const note = active.notePaths.includes(part.note) ? part.note : '';
      if (pdf) children.add(pdf);
      if (note) notes.add(note);
      if (pdf || note) book.parts.push({ ...part, pdf, note });
    }
  }
  return { children, notes };
}

function organize(explorer, room, book, candidates, change, target) {
  const { Modal, setIcon } = require('obsidian');
  const { app } = explorer.plugin;
  const modal = new Modal(app);
  modal.setTitle('Organize as chapters');
  const root = modal.contentEl;
  root.classList.add('sh-organize');
  root.createEl('strong', { text: book.label });
  const list = root.createDiv();
  const status = root.createDiv({ attr: { role: 'status' } });
  const footer = root.createDiv({ cls: 'modal-button-container' });
  const draft = structuredClone(room.pdfChapters?.[book.pdf] || []);
  const snapshot = () => JSON.stringify([room.pdfChapters, room.supplements, room.chapterDirs, room.doneMaterials, room.pdfPaths, room.notePaths]);
  const before = snapshot();
  const blank = () => ({ title: '', pdf: '', note: '' });
  if (!draft.length || target === 'add') draft.push(blank());

  function button(parent, text, icon, fn) {
    const el = parent.createEl('button', { attr: { title: text, 'aria-label': text } });
    if (icon) setIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
    else el.textContent = text;
    el.onclick = fn;
    return el;
  }
  function render(focus, field = 'title') {
    list.replaceChildren();
    draft.forEach((part, index) => {
      const row = list.createDiv({ cls: 'sh-organize-row' });
      const line = row.createDiv();
      line.createSpan({ text: String(index + 1).padStart(2, '0') });
      const title = line.createEl('input', { attr: { placeholder: 'Chapter title', 'aria-label': 'Chapter ' + (index + 1) + ' title' } });
      title.value = part.title;
      title.oninput = () => { part.title = title.value; };
      function move(delta) {
        draft.splice(index, 1);
        draft.splice(index + delta, 0, part);
        render(part);
      }
      button(line, 'Move up', 'arrow-up', () => move(-1)).disabled = index === 0;
      button(line, 'Move down', 'arrow-down', () => move(1)).disabled = index === draft.length - 1;
      button(line, 'Remove chapter', 'x', () => {
        draft.splice(index, 1);
        render(draft[index] || draft.at(-1));
        if (!draft.length) add.focus();
      });
      const files = row.createDiv();
      const selects = { title };
      for (const key of ['pdf', 'note']) {
        const label = files.createEl('label', { text: key === 'pdf' ? 'PDF' : 'Note' });
        const select = selects[key] = label.createEl('select', { cls: 'dropdown' });
        select.createEl('option', { value: '', text: 'None' });
        const paths = candidates[key];
        const counts = new Map();
        for (const path of paths) {
          const name = path.split('/').pop();
          counts.set(name, (counts.get(name) || 0) + 1);
        }
        if (part[key] && !paths.includes(part[key]))
          select.createEl('option', { value: part[key], text: 'Unavailable · ' + part[key] });
        for (const path of paths) {
          const name = path.split('/').pop();
          const option = select.createEl('option', {
            value: path, text: counts.get(name) > 1 ? path : name, attr: { title: path },
          });
          option.disabled = draft.some(other => other !== part && other[key] === path);
        }
        select.value = part[key] || '';
        select.onchange = () => {
          const old = part[key];
          part[key] = select.value;
          if (key === 'pdf' && part.pdf && !part.note)
            part.note = suggestedNote(part.pdf, candidates.note.filter(n => !draft.some(p => p.note === n)));
          if (!part.title.trim() || (old && part.title === titleFor(old)))
            part.title = titleFor(part.pdf || part.note || '');
          render(part, key);
        };
      }
      if (part === focus) selects[field].focus();
    });
    if (!draft.length) list.createEl('p', { text: 'Saving will return the files to Books and Topic notes.' });
  }
  const add = button(footer, 'Add chapter', null, () => {
    draft.push(blank());
    render(draft.at(-1), 'pdf');
  });
  button(footer, 'Cancel', null, () => modal.close());
  const save = button(footer, 'Save chapters', null, async () => {
    save.disabled = true;
    try {
      const parts = draft.map(({ title, pdf, note }, i) => {
        if (!title.trim() || !(pdf || note)) throw Error('Choose a file and enter a title for chapter ' + (i + 1) + '.');
        return { title: title.trim(), pdf, note };
      });
      await change(() => {
        if (before !== snapshot()) throw Error('Chapters changed. Reopen the organizer.');
        const active = require('./materials').activeMaterials(room);
        for (const path of [book.pdf, ...parts.flatMap(p => [p.pdf, p.note]).filter(Boolean)]) {
          const paths = /\.md$/i.test(path) ? active.notePaths : active.pdfPaths;
          if (!paths.includes(path) || !app.vault.getAbstractFileByPath(path) || room.supplements?.['pdf:' + path])
            throw Error('Unavailable file: ' + path);
        }
        const pdfChapters = { ...room.pdfChapters };
        if (parts.length) pdfChapters[book.pdf] = parts;
        else delete pdfChapters[book.pdf];
        return { pdfChapters, expandedOutlines: [...new Set([...(room.expandedOutlines || []), book.key])] };
      });
      modal.close();
    } catch (error) {
      status.textContent = error.message;
      save.disabled = false;
    }
  });
  save.classList.add('mod-cta');
  modal.open();
  render(target?.part ? draft[target.part - 1] : draft.at(-1), target?.field || 'title');
}

function renderParts(body, explorer, room, book, setIcon) {
  const { layout, app } = explorer.plugin;
  const rows = book.parts.map((part, index) => {
    const row = body.createDiv({ cls: 'sh-pdf-part' });
    function open(pdf, note) {
      return explorer.run(async () => {
        if (room !== explorer.plugin.getActiveClassroom()) return;
        for (const path of [pdf, note]) {
          if (path && !app.vault.getAbstractFileByPath(path)) throw Error('Missing file: ' + path);
        }
        const tasks = [];
        if (note) tasks.push(layout.openNoteOrCanvasInLeftPane(note, { room }));
        if (pdf) tasks.push(layout.openWebsiteOrPdfInRightPane({ ...room.pdfStates?.[pdf], kind: 'pdf', file: pdf }, room));
        await Promise.all(tasks);
      });
    }
    const main = row.createEl('button', { cls: 'sh-part-title' });
    main.dataset.shakthiControl = 'part-' + book.key + '-' + index;
    main.createSpan({ text: String(index + 1).padStart(2, '0') });
    const caption = main.createSpan({ text: part.title });
    main.onclick = () => open(part.pdf, part.note);
    const actions = row.createDiv({ cls: 'sh-part-actions' });
    for (const [field, label, icon] of [['pdf','PDF','file-text'], ['note','Note','notebook-pen']]) {
      const path = part[field];
      const action = actions.createEl('button', { attr: { 'aria-label': (path ? 'Open ' : 'Add ') + label + ' for ' + part.title } });
      setIcon(action.createSpan({ attr: { 'aria-hidden': 'true' } }), path ? icon : 'plus');
      action.createSpan({ text: label });
      action.onclick = () => path ? open(field === 'pdf' && path, field === 'note' && path)
        : book.organize({ part: index + 1, field });
    }
    return { caption, part };
  });
  body.createEl('button', { text: 'Add chapter' }).onclick = () => book.organize('add');
  return roots => {
    const pages = new Map();
    function visit(nodes) {
      for (const node of nodes) {
        const key = node.title.toLowerCase();
        if (node.page) pages.set(key, pages.has(key) ? null : node.page);
        visit(node.children);
      }
    }
    visit(roots);
    for (const { caption, part } of rows) {
      const page = pages.get(part.title.toLowerCase()) || (part.note && pages.get(titleFor(part.note).toLowerCase()));
      if (page) caption.createEl('small', { text: 'Also in full PDF · p. ' + page });
    }
  };
}

module.exports = { chapterLibrary, organize, renderParts, suggestedNote };
