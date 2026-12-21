const { Modal, Setting, Notice } = require('obsidian');

const { fonts } = require('./paper');

function fontOptions(explorer, room) {
  const plugin = explorer.plugin;
  const available = plugin.paper?.getAvailableFonts?.() || fonts;
  const modal = new Modal(plugin.app);
  modal.setTitle('Note font');
  const root = modal.contentEl;
  let font = available.includes(room.noteFont) ? room.noteFont : '';
  let size = room.noteSize || 18;
  const preview = root.createDiv({ cls: 'sh-font-preview' });
  preview.createSpan({ text: 'Decision making' }).style.textDecoration = 'underline';
  preview.append(' · Too much context can hide the signal in the noise.');
  const grid = root.createDiv({ cls: 'sh-font-grid' });
  const draw = () => {
    preview.style.fontFamily = font ? JSON.stringify(font) + ', var(--font-text)' : 'var(--font-text)';
    preview.style.fontSize = size + 'px';
    for (const button of grid.children) button.setAttribute('aria-pressed', String(button.value === font));
  };
  for (const name of ['', ...available]) {
    const label = name || 'Vault font';
    const b = grid.createEl('button', { text: label, attr: { title: label } });
    b.value = name;
    b.style.fontFamily = name ? JSON.stringify(name) + ', var(--font-text)' : 'var(--font-text)';
    b.onclick = () => { font = name; draw(); };
  }
  const footer = root.createDiv({ cls: 'sh-font-footer' });
  const sizeControl = footer.createDiv({ cls: 'sh-font-size' });
  sizeControl.createSpan({ text: 'Size' });
  const range = sizeControl.createEl('input', { type: 'range', attr: { min: '16', max: '24', step: '1', 'aria-label': 'Font size' } });
  range.value = String(size);
  const sizeReadout = sizeControl.createSpan({ cls: 'sh-font-size-val', text: size + 'px' });
  range.oninput = () => {
    size = Number(range.value);
    sizeReadout.textContent = size + 'px';
    draw();
  };
  const actions = footer.createDiv({ cls: 'sh-font-actions' });
  actions.createEl('button', { text: 'Reset' }).onclick = () => save('', null);
  const apply = actions.createEl('button', { cls: 'mod-cta', text: 'Apply' });
  apply.onclick = () => save(font, size);
  draw();
  function save(noteFont, noteSize) {
    explorer.run(async () => {
      const current = plugin.store.getClassroom(room.id);
      if (!current) return modal.close();
      Object.assign(current, { noteFont, noteSize });
      await plugin.store.save();
      plugin.refreshClassroomUi();
      modal.close();
    });
  }
  modal.open();
}

function editTime(explorer, room, key) {
  const { app, tracker } = explorer.plugin;
  const modal = new Modal(app);
  modal.setTitle('Edit study time');
  const root = modal.contentEl;
  const seconds = tracker.getSeconds(key, room.id);
  root.createEl('p', { text: room.name + ' · ' + key + ' · ' + Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's' });
  let input;
  new Setting(root).setName('Total minutes').setDesc('Notes and recorded sessions stay in your history.')
    .addText(t => {
      input = t.inputEl;
      Object.assign(input, { type: 'number', min: '0', max: '1440', step: '1', required: true, value: String(Math.floor(seconds / 60)) });
      input.setAttribute('aria-label', 'Total minutes');
    });
  new Setting(root)
    .addButton(b => b.setButtonText('Reset to zero').onClick(() => { input.value = '0'; input.focus(); }))
    .addButton(b => b.setButtonText('Cancel').onClick(() => modal.close()))
    .addButton(b => b.setButtonText('Save').setCta().onClick(() => explorer.run(async () => {
      if (!input.reportValidity()) return;
      b.setDisabled(true);
      try {
        await tracker.correctTime(key, room.id, input.valueAsNumber * 60);
        explorer.refresh(true);
        modal.close();
        new Notice('Study time updated for ' + key);
      } finally { b.setDisabled(false); }
    })));
  modal.open();
}

module.exports = { fontOptions, editTime };
