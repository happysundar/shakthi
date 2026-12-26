const { addMaterial, classroomSourceChoices, openResource, resourceKey } = require('./course');

function promptMaterial(context, item) {
  const { Modal, FuzzySuggestModal } = require('obsidian');
  const { explorer, room, material } = context;
  const plugin = explorer.plugin;
  const modal = new Modal(plugin.app);
  modal.setTitle(item ? 'Add lecture material' : 'Add course resource');
  const form = modal.contentEl.createEl('form', { cls: 'sh-website-form' });
  function field(label, tag, choices) {
    const row = form.createEl('label', { cls: 'sh-website-field', text: label });
    const control = row.createEl(tag);
    for (const text of choices || []) control.createEl('option', { text });
    return control;
  }
  const kind = field('Category', 'select', ['Reading', 'Slides', 'Homework', 'Notes']);
  const mode = field('Source', 'select', ['Copy vault file', 'Web link', 'New note', 'Link classroom material']);
  const name = field('Title', 'input');
  const link = field('URL', 'input');
  const status = form.createDiv({ attr: { role: 'status' } });
  const actions = form.createDiv({ cls: 'modal-button-container' });
  actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
  const save = actions.createEl('button', { cls: 'mod-cta', attr: { type: 'submit' } });
  mode.onchange = () => {
    const linked = mode.selectedIndex === 3;
    name.parentElement.hidden = name.disabled = mode.selectedIndex === 0 || linked;
    link.parentElement.hidden = link.disabled = mode.selectedIndex !== 1;
    name.required = mode.selectedIndex !== 3;
    link.required = mode.selectedIndex === 1;
    save.textContent = mode.selectedIndex === 0 ? 'Choose file…' : linked ? 'Choose material…' : 'Add resource';
    status.textContent = '';
  };
  mode.onchange();
  async function submit(source, ref) {
    if (save.disabled) return;
    save.disabled = true;
    try {
      const url = link.disabled ? '' : require('./webview').studyUrl(link.value.trim())?.href;
      if (!link.disabled && !url) throw Error('Enter an HTTP or HTTPS study link.');
      const label = ref ? source.label.replace(/\s+·\s+(PDF|Website|Video)$/, '') : source?.basename || name.value.trim();
      const path = await addMaterial(plugin, room, material, item, kind.value, label, url, source, ref?.ref);
      modal.close();
      if (!source && !url && !ref) await plugin.layout.openNoteOrCanvasInLeftPane(path, { room });
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (mode.selectedIndex === 1 || mode.selectedIndex === 2) return submit();
    if (mode.selectedIndex === 3) {
      const choices = classroomSourceChoices(room, material);
      if (!choices.length) {
        status.textContent = 'Add a PDF or website to the classroom first.';
        return;
      }
      const picker = new class extends FuzzySuggestModal {
        getItems() { return choices; }
        getItemText(item) { return item.label; }
        onChooseItem(item) { submit(item, item); }
      }(plugin.app);
      picker.setPlaceholder('Choose classroom material to link');
      picker.open();
      return;
    }
    const picker = new class extends FuzzySuggestModal {
      getItems() { return plugin.app.vault.getFiles().filter(file => ['pdf', 'md', 'canvas'].includes(file.extension)); }
      getItemText(file) { return file.path; }
      onChooseItem(file) { submit(file); }
    }(plugin.app);
    picker.setPlaceholder('Choose a PDF, note or canvas to copy');
    picker.open();
  };
  modal.open();
}

function resourceAction(body, context, resource, item) {
  const { explorer, material, room, icon } = context;
  const { layout, store } = explorer.plugin;
  const glyph = resource.ref ? 'book-open' : resource.url ? 'link' : 'file-text';
  const line = body.createDiv({ cls: 'sh-resource-line' });
  const open = line.createEl('button');
  icon(open.createSpan(), glyph);
  if (resource.kind) open.createEl('small', { text: resource.kind });
  open.createDiv({ text: resource.name });
  open.onclick = () => explorer.run(async () => openResource(layout, room, resource));
  if (resource.kind === 'Homework') {
    const check = line.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Complete ' + resource.name, title: 'Homework complete' } });
    check.checked = !!resource.done;
    check.onchange = () => explorer.run(() => layout.enqueue(async () => {
      const owner = item ? material.course.items.find(row => row.id === item.id) : material.course;
      const key = resourceKey(resource);
      const current = owner?.resources?.find(row => resourceKey(row) === key);
      if (!current || !room.websites.includes(material)) throw Error('Reopen the course.');
      const previous = current.done;
      current.done = check.checked;
      try { await store.save(); }
      catch (error) { current.done = previous; check.checked = !!previous; throw error; }
    }));
  }
}

function courseResources(parent, context) {
  const { explorer, material, icon } = context;
  const body = parent;
  for (const resource of material.course.resources || []) resourceAction(body, context, resource, null);
  if (!(material.course.resources || []).length) body.createEl('small', { text: 'No resources yet.' });
  const add = body.createEl('button');
  icon(add.createSpan(), 'plus');
  add.createDiv({ text: 'Add resource' });
  add.onclick = () => promptMaterial(context, null);
}

function materials(parent, context, item, play, write) {
  const { explorer, material, icon } = context;
  const { app } = explorer.plugin;
  const body = parent.createDiv({ cls: 'sh-lecture-materials' });
  function action(title, glyph, handler, category) {
    const button = body.createEl('button');
    icon(button.createSpan(), glyph);
    if (category) button.createEl('small', { text: category });
    button.createDiv({ text: title });
    button.onclick = () => explorer.run(handler);
    return button;
  }
  if (item) {
    if (!item.unavailable) action('Play lecture', 'circle-play', play);
    action(item.note ? 'Open lecture note' : 'Create lecture note', 'file-text', write);
    if (!item.note) {
      action('Link existing note…', 'file-symlink', () => {
        const { FuzzySuggestModal } = require('obsidian');
        const files = app.vault.getMarkdownFiles?.() || app.vault.getFiles?.().filter(f => f.extension === 'md') || [];
        const picker = new class extends FuzzySuggestModal {
          getItems() { return files; }
          getItemText(file) { return file.path; }
          onChooseItem(file) {
            explorer.run(() => require('./course').linkLectureNote(explorer.plugin, context.room, material, item, file.path));
          }
        }(app);
        picker.setPlaceholder('Choose a Markdown note to link');
        picker.open();
      });
    }
    const id = item.id.match(/^youtube:([\w-]+)$/)?.[1];
    const video = id && item.note && app.vault.getAbstractFileByPath(item.note.slice(0, item.note.lastIndexOf('/')) + '/media/YouTube-' + id + '.mp4');
    if (video) action('Local video', 'film', () => app.workspace.getLeaf('tab').openFile(video));
    for (const resource of item.resources || []) resourceAction(body, context, resource, item);
    action('Add material', 'plus', () => promptMaterial(context, item));
  }
}

module.exports = { courseResources, materials, promptMaterial };