const kinds = ['Note', 'Tip', 'Important', 'Question', 'Warning', 'Example', 'Definition',
  'Info', 'Abstract', 'Todo', 'Success', 'Failure', 'Danger', 'Bug', 'Quote'];
const colors = { Auto: '', Blue: '#80b6ff', Mint: '#57c9a2', Amber: '#f0b747', Violet: '#b9a1ff', Rose: '#ff948b', Clear: '' };
const styles = ['Title band', 'Tabbed note', 'Accent', 'Tinted', 'Solid', 'Outline'];
const header = /^(\s*>[ \t]*\[!)([\w-]+)(?:\|([^\]]*))?\]/;
function option(meta, key) {
  return meta?.split(/\s+/).find(s => s.startsWith('sh-' + key + '-'))?.slice(key.length + 4);
}

// Keep unrelated Obsidian metadata, fold flags, title markup and body intact.
function formatHeader(line, key, value) {
  const match = header.exec(line);
  if (!match || (value && !/^[\w-]+$/.test(value))) return line;
  const [, prefix, kind, meta] = match;
  if (key === 'kind') return prefix + value + line.slice(prefix.length + kind.length);
  const parts = (meta || '').split(/\s+/).filter(s => s && !s.startsWith('sh-' + key + '-'));
  if (value) parts.push('sh-' + key + '-' + value);
  return prefix + kind + (parts.length ? '|' + parts.join(' ') : '') + line.slice(match[0].length - 1);
}

function conversion(editor) {
  const from = editor.getCursor('from'), to = editor.getCursor('to');
  const line = n => editor.getLine(n);
  const quoted = n => /^\s*>/.test(line(n));
  let start = from.line, end = to.line;
  const selected = start !== end || from.ch !== to.ch;
  if (end > start && !to.ch) end--;
  if (!selected) {
    if (!line(start).trim()) return;
    const boundary = /^\s*(?:$|>|#{1,6}\s|[-+*]\s|\d+[.)]\s|```|~~~)/;
    const same = quoted(start) ? quoted : n => !boundary.test(line(n));
    if (same(start)) {
      while (start && same(start - 1)) start--;
      while (end + 1 < editor.lineCount() && same(end + 1)) end++;
    }
  }
  const rows = Array.from({ length: end - start + 1 }, (_, i) => line(start + i));
  if (rows.some(row => header.test(row))) return;
  if (quoted(start)) {
    for (let n = start - 1; n >= 0 && quoted(n); n--) if (header.test(line(n))) return;
  }
  const quote = rows.every(row => /^\s*>/.test(row));
  // Split a partial quote into independent blocks, retaining the quote markers.
  const marker = row => row.match(/^\s*>[ \t]?/)?.[0] || '';
  const left = selected && (!quote || from.ch > marker(rows[0]).length) ? from.ch : 0;
  const right = selected && end === to.line ? to.ch : line(end).length;
  rows[rows.length - 1] = rows.at(-1).slice(0, right);
  rows[0] = rows[0].slice(left);
  if (quote && left) rows[0] = '> ' + rows[0];
  if (quote && right < marker(line(end)).length) return;
  if (!rows.some(row => (quote ? row.slice(marker(row).length) : row).trim())) return;
  const body = quote ? rows : rows.map(row => row ? '> ' + row : '>');
  const before = left ? '\n\n' : start && quoted(start - 1) ? '\n' : '';
  const after = right < line(end).length ? '\n\n' + (quote ? '> ' : '') : end + 1 < editor.lineCount() && quoted(end + 1) ? '\n' : '';
  const text = before + (quote ? '> [!quote]' : '> [!note]') + '\n' + body.join('\n') + after;
  return { text, from: { line: start, ch: left }, to: { line: end, ch: right } };
}

function installCallouts(plugin, { FuzzySuggestModal, getIconIds, setIcon, Menu }) {
  if (!plugin.registerDomEvent) return;
  const { workspace } = plugin.app;
  plugin.registerEvent(workspace.on('editor-menu', (menu, editor, info) => {
    const view = info?.getMode ? info : workspace.activeLeaf?.view;
    const eligible = () => view?.editor === editor && view.getMode() === 'source' &&
      view.containerEl.classList.contains('sh-note-mode');
    if (!eligible() || editor.listSelections().length !== 1) return;
    const edit = conversion(editor);
    if (!edit) return;
    const file = view.file, doc = editor.cm?.state.doc;
    menu.addItem(item => item.setTitle('Turn into callout').setIcon('message-square-quote')
      .onClick(() => {
        if (!eligible() || file !== view.file || editor.cm?.state.doc !== doc) return;
        editor.replaceRange(edit.text, edit.from, edit.to);
        editor.focus();
      }));
  }));
  let selected;
  function close() {
    selected?.observer.disconnect();
    selected?.bar.remove();
    selected = null;
  }
  plugin.register(close);
  for (const event of ['active-leaf-change', 'file-open']) plugin.registerEvent(workspace.on(event, close));
  // Obsidian can render the callout itself as the postprocessor root and
  // finish installing its default icon after the Markdown callbacks return.
  plugin.registerMarkdownPostProcessor(el => {
    const selector = '.callout[data-callout-metadata*="sh-icon-"],.callout[data-callout="definition"]';
    const boxes = el.matches(selector) ? [el] : el.querySelectorAll(selector);
    for (const box of boxes) {
      const icon = option(box.dataset.calloutMetadata, 'icon') || 'book-open';
      box.style.setProperty('--callout-icon', icon);
      requestAnimationFrame(() => {
        const slot = box.querySelector(':scope > .callout-title > .callout-icon');
        if (slot && box.isConnected && box.matches(selector)) setIcon(slot, icon);
      });
    }
  });

  function show(view, box) {
    const editor = view.editor;
    const cm = editor.cm;
    const block = box.closest('.cm-callout');
    if (!block || !cm?.contentDOM.contains(block) || block.querySelector('.callout') !== box) return;
    const doc = cm.state.doc;
    const pos = doc.lineAt(cm.posAtDOM(block)).number - 1;
    const line = editor.getLine(pos);
    const match = header.exec(line);
    if (!match || match[2].toLowerCase() !== box.dataset.callout) return;
    const file = view.file;
    const bar = box.createDiv({ cls: 'sh-callout-tools', attr: { role: 'group', 'aria-label': 'Callout formatting' } });
    const observer = new MutationObserver(() => {
      if (!box.isConnected || view.getMode() !== 'source' || view.getState().source ||
          !view.containerEl.classList.contains('sh-note-mode')) close();
    });
    observer.observe(view.containerEl, { attributes: true, attributeFilter: ['class', 'data-mode'] });
    observer.observe(cm.contentDOM, { childList: true, subtree: true });
    selected = { bar, box, observer };
    bar.onmousedown = event => event.stopPropagation();
    bar.onclick = event => event.stopPropagation();
    function update(key, value) {
      if (view.file !== file || view !== workspace.activeLeaf?.view || view.getMode() !== 'source' ||
          view.getState().source || editor.cm.state.doc !== doc || !box.isConnected) return close();
      const next = formatHeader(line, key, value);
      if (line === next) return;
      close();
      editor.replaceRange(next, { line: pos, ch: 0 }, { line: pos, ch: line.length });
      // Live Preview replaces the widget when its Markdown changes.
      requestAnimationFrame(() => {
        if (plugin.unloading || selected || view.file !== file || editor.getLine(pos) !== next ||
            view !== workspace.activeLeaf?.view || view.getMode() !== 'source' || view.getState().source) return;
        const widget = [...cm.contentDOM.querySelectorAll('.cm-callout')].find(el =>
          cm.state.doc.lineAt(cm.posAtDOM(el)).number === pos + 1);
        const replacement = widget?.querySelector('.callout');
        if (replacement) show(view, replacement);
      });
    }
    function button(label, icon, title, click) {
      const b = bar.createEl('button', { attr: { type: 'button', 'aria-label': title, title } });
      if (icon) setIcon(b.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
      if (label) b.createSpan({ text: label });
      b.onclick = () => click(b);
      return b;
    }
    function dropdown(key, title, values, current) {
      const b = button(current, null, title + ' · ' + current, target => {
        const menu = new Menu();
        for (const value of values) menu.addItem(item => item.setTitle(value).setChecked(value === current)
          .onClick(() => update(key, value === 'Title band' ? '' : value.toLowerCase().replace(' ', '-'))));
        const rect = target.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom });
      });
      setIcon(b.createSpan(), 'chevron-down');
    }
    const meta = match[3];
    dropdown('kind', 'Kind', kinds, kinds.find(k => k.toLowerCase() === box.dataset.callout) || match[2]);
    button('Icon', 'shapes', 'Change icon', () => {
      class IconPicker extends FuzzySuggestModal {
        getItems() { return ['', ...getIconIds().filter(id => /^[\w-]+$/.test(id))]; }
        getItemText(id) { return id ? id.replace(/^lucide-/, '').replaceAll('-', ' ') : 'Use kind default'; }
        renderSuggestion(result, el) {
          el.addClass('sh-icon-choice');
          setIcon(el.createSpan(), result.item || 'rotate-ccw');
          el.createSpan({ text: this.getItemText(result.item) });
        }
        onChooseItem(id) { update('icon', id); }
      }
      const modal = new IconPicker(plugin.app);
      modal.setPlaceholder('Search icons');
      modal.open();
    });
    dropdown('style', 'Appearance', styles, styles.find(s => s.toLowerCase().replace(' ', '-') === option(meta, 'style')) || 'Title band');
    const palette = bar.createDiv({ cls: 'sh-callout-palette', attr: { role: 'group', 'aria-label': 'Background' } });
    palette.createSpan({ text: 'Background' });
    for (const [name, color] of Object.entries(colors)) {
      const value = name === 'Auto' ? '' : name.toLowerCase();
      const b = button('', color ? null : value ? 'ban' : 'rotate-ccw', 'Background · ' + name, () => update('bg', value));
      palette.append(b);
      b.setAttribute('aria-pressed', String((option(meta, 'bg') || '') === value));
      if (color) b.style.setProperty('--swatch', color);
    }
  }
  // CodeMirror can reveal raw Markdown on mouse down, before the click
  // reaches the rendered callout. Leave links, folds and the edit button alone.
  plugin.registerDomEvent(document, 'mousedown', event => {
    if (event.button !== 0 || event.target.closest('a,input,textarea,button,.callout-fold,.edit-block-button,.internal-embed')) return;
    if (event.target.closest('.sh-note-mode .is-live-preview .cm-callout .callout')) event.stopPropagation();
  }, true);
  plugin.registerDomEvent(document, 'click', event => {
    if (event.target.closest('.sh-callout-tools,.menu,.modal-container,.suggestion-container,.prompt')) return;
    const box = event.target.closest('.callout');
    if (box && box === selected?.box) return;
    close();
    const view = workspace.activeLeaf?.view;
    if (!box || !view?.containerEl.classList.contains('sh-note-mode') ||
        !view.containerEl.contains(box) || view.getMode() !== 'source' || view.getState().source ||
        event.target.closest('button,a,input,textarea,.callout-fold,.edit-block-button,.internal-embed')) return;
    show(view, box);
    if (selected) event.stopPropagation();
  }, true);
  plugin.registerDomEvent(document, 'keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('.menu,.modal-container,.prompt')) close();
  });
}

module.exports = { conversion, formatHeader, option, installCallouts };
