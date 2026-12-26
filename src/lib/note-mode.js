const { createTocController } = require('./note-toc');

// Reading view can omit Markdown syntax. Only accept a unique match inside
// the rendered section, and never infer an insertion point from scroll alone.
function readingOffset(source, start, end, text, offset) {
  if (!text?.trim() || !Number.isInteger(offset) || offset < 0 || offset > text.length ||
      !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > source.length) return null;
  const block = source.slice(start, end);
  const at = block.indexOf(text);
  if (at < 0 || at !== block.lastIndexOf(text)) return null;
  return start + at + offset;
}

function clickedOffset(view, event) {
  const renderer = view.previewMode.renderer;
  const doc = event.target.ownerDocument;
  const point = doc.caretPositionFromPoint?.(event.clientX, event.clientY);
  const node = point?.offsetNode;
  if (node?.nodeType !== 3 || !event.target.contains(node) || renderer.text !== view.data) return null;
  const section = renderer.sections?.find(s => s.el?.contains(node));
  if (!section || !section.el.matches('.el-p,.el-h1,.el-h2,.el-h3,.el-h4,.el-h5,.el-h6,.el-ul,.el-ol,.el-blockquote,.el-div:has(> .callout)')) return null;
  const range = doc.createRange();
  range.setStart(node, point.offset);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  if (!rect.height || Math.abs(rect.left - event.clientX) > 16 ||
      event.clientY < rect.top - 5 || event.clientY > rect.bottom + 5) return null;
  const offset = readingOffset(view.data, section.start?.offset, section.end?.offset, node.data, point.offset);
  return offset == null ? null : { offset, rect };
}

const HAND_PEN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 3.5 6 6L9 21H3v-6L14.5 3.5z"/><path d="m12 6 6 6"/><path d="M2 21h20"/><path d="M7 14c-1.5 0-3 .8-3 2.5"/></svg>';
const NOTE_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>';

function commandClick(event) {
  return event.button === 0 && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

function installNoteMode(plugin) {
  const { workspace } = plugin.app;
  if (!workspace.getLeavesOfType || !plugin.registerDomEvent) return;
  let setIcon;
  try { ({ setIcon } = require('obsidian')); } catch {}
  const toc = createTocController(plugin, setIcon);
  const controls = new Map();
  const eligible = leaf => leaf?.parent && leaf.parent === plugin.layout.groups.left &&
    plugin.getActiveClassroom() && leaf.view?.getViewType() === 'markdown';
  let anchor;
  function clear() {
    anchor?.mark.remove();
    anchor = null;
  }
  async function change(view, read) {
    clear();
    const leaf = view.leaf;
    const state = leaf.getViewState();
    await leaf.setViewState({ ...state, active: true, state: {
      ...state.state, mode: read ? 'preview' : 'source', source: false,
    } });
    sync();
  }
  function remove(view, control) {
    if (toc.isOpenFor(view)) toc.close(false);
    control.observer.disconnect();
    control.bar.remove();
    control.tocWrap?.remove();
    view.containerEl.classList.remove('sh-note-mode');
    controls.delete(view);
    if (anchor?.view === view) clear();
  }
  function sync() {
    if (plugin.unloading) return;
    if (anchor && (anchor.view !== workspace.activeLeaf?.view || anchor.view.file !== anchor.file ||
        anchor.view.getMode() !== 'preview' || anchor.view.data !== anchor.data)) clear();
    const leaves = workspace.getLeavesOfType('markdown').filter(eligible);
    for (const [view, control] of controls) {
      if (!leaves.some(l => l.view === view) || !view.containerEl.contains(control.bar)) remove(view, control);
    }
    for (const { view } of leaves) {
      const actions = view.containerEl.querySelector('.view-header .view-actions');
      if (!actions) continue;
      if (!controls.has(view)) {
        view.containerEl.classList.add('sh-note-mode');
        const bar = actions.createDiv({ cls: 'sh-mode-bar' });
        actions.prepend(bar);
        const status = bar.createSpan({ cls: 'sh-mode-status' });
        const button = bar.createEl('button');
        const modeIcon = button.createSpan?.({ cls: 'sh-mode-btn-icon', attr: { 'aria-hidden': 'true' } });
        const modeLabel = button.createSpan?.({ cls: 'sh-mode-btn-label' });
        button.onclick = () => plugin.run(() => change(view, view.getMode() !== 'preview'));
        let tocWrap = null;
        let tocButton = null;
        if (actions.createDiv && actions.createEl) {
          tocWrap = actions.createDiv({ cls: 'sh-toc-wrap' });
          tocButton = tocWrap.createEl('button', {
            cls: 'clickable-icon view-action sh-toc-action',
            attr: {
              type: 'button',
              'aria-label': 'Table of contents',
              title: 'Table of contents',
              'aria-expanded': 'false',
            },
          });
          const iconSlot = tocButton.createSpan({ cls: 'sh-toc-btn-icon', attr: { 'aria-hidden': 'true' } });
          setIcon?.(iconSlot, 'network');
          if (!iconSlot.firstChild) setIcon?.(iconSlot, 'list-tree');
          tocButton.createSpan({ cls: 'sh-toc-btn-label', text: 'Contents' });
          const more = actions.querySelector?.('.view-action[aria-label="More options"]');
          if (more?.before) more.before(tocWrap);
          tocButton.onclick = event => {
            event.stopPropagation();
            toc.toggle(view, tocButton, tocWrap);
          };
        }
        const observer = new MutationObserver(sync);
        observer.observe(view.containerEl, { attributes: true, attributeFilter: ['data-mode'] });
        controls.set(view, { bar, status, button, modeIcon, modeLabel, tocWrap, tocButton, observer });
      }
      const { status, button, modeIcon, modeLabel, tocWrap } = controls.get(view);
      if (tocWrap && !actions.contains?.(tocWrap)) {
        const more = actions.querySelector?.('.view-action[aria-label="More options"]');
        if (more?.before) more.before(tocWrap);
        else actions.append?.(tocWrap);
      }
      const read = view.getMode() === 'preview';
      const stateName = read ? 'Reading' : view.getState().source ? 'Source' : 'Editing';
      const actionName = read ? 'Edit' : 'Done';
      status.textContent = stateName;
      if (modeIcon && modeLabel) {
        modeIcon.innerHTML = read ? NOTE_ICON_SVG : HAND_PEN_SVG;
        modeLabel.textContent = actionName;
      } else {
        button.textContent = actionName;
      }
      button.dataset.mode = read ? 'reading' : 'editing';
      button.title = read ? 'Reading mode — click to edit in Live Preview' : 'Editing mode — click to return to reading';
      button.setAttribute?.('aria-label', button.title);
    }
  }
  plugin.syncNoteMode = sync;
  for (const name of ['layout-change', 'active-leaf-change', 'file-open']) {
    plugin.registerEvent(workspace.on(name, () => {
      toc.close(false);
      sync();
    }));
  }
  workspace.onLayoutReady(() => { if (!plugin.unloading) sync(); });
  plugin.register(() => {
    toc.close(false);
    clear();
    for (const [view, control] of controls) remove(view, control);
  });

  function readingView(target, leaf = workspace.activeLeaf) {
    if (!eligible(leaf) || leaf.view.getMode() !== 'preview' ||
        !leaf.view.previewMode.renderer.previewEl.contains(target) ||
        target.closest('input,textarea,button,select,summary,a,[role=button],[role=link],.internal-link,.external-link,video,audio,[contenteditable=true],.internal-embed,.metadata-container')) return null;
    return leaf.view;
  }
  const cursor = 'sh-command-edit';
  function hint(event) {
    document.body.classList.toggle(cursor, event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey);
  }
  const resetHint = () => document.body.classList.remove(cursor);
  plugin.registerDomEvent(document, 'keydown', hint, true);
  plugin.registerDomEvent(document, 'keyup', hint, true);
  plugin.registerDomEvent(window, 'blur', resetHint);
  plugin.register(resetHint);
  plugin.registerDomEvent(window, 'resize', clear);
  plugin.registerDomEvent(document, 'pointerdown', clear, true);
  plugin.registerDomEvent(document, 'scroll', event => {
    if (anchor && event.target.contains(anchor.view.previewMode.renderer.previewEl)) clear();
  }, true);
  plugin.registerDomEvent(document, 'click', event => {
    const view = readingView(event.target);
    if (event.metaKey || !view || !document.getSelection()?.isCollapsed || event.detail !== 1) return;
    const point = clickedOffset(view, event);
    if (!point) return;
    const mark = document.body.createDiv({ cls: 'sh-paste-point', attr: { 'aria-hidden': 'true' } });
    const { left, top, height } = point.rect;
    Object.assign(mark.style, { left: left + 'px', top: top + 'px', height: height + 'px' });
    anchor = { view, file: view.file, data: view.data, offset: point.offset, mark };
  });
  function editAt(view, file, original, offset, data) {
    plugin.run(async () => {
      if (plugin.unloading || !eligible(view.leaf) || workspace.activeLeaf?.view !== view ||
          view.file !== file || view.getMode() !== 'preview') return;
      await change(view, false);
      if (plugin.unloading || !eligible(view.leaf) || view.file !== file || workspace.activeLeaf?.view !== view ||
          view.getMode() !== 'source' || view.getState().source) return;
      const editor = view.editor;
      editor.focus();
      const text = editor.getValue();
      if (offset == null || text !== original) {
        if (data) throw new Error('Click where you want to paste, then paste again.');
        offset = text.length;
      }
      editor.setCursor(editor.offsetToPos(offset));
      editor.scrollIntoView({ from: editor.getCursor(), to: editor.getCursor() });
      if (!data) return;
      const target = editor.cm?.contentDOM;
      if (!target || !data.types.length ||
          target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))) {
        throw new Error('Paste again in the editor.');
      }
    });
  }
  plugin.registerDomEvent(document, 'click', event => {
    if (!commandClick(event) || event.defaultPrevented) return;
    const leaf = workspace.getLeavesOfType('markdown').find(l => l.view.containerEl.contains(event.target));
    if (!leaf) return;
    const view = readingView(event.target, leaf);
    if (!view) return;
    if (workspace.activeLeaf !== leaf) workspace.setActiveLeaf(leaf, { focus: true });
    const point = clickedOffset(view, event);
    const offset = point?.offset ?? null;
    event.preventDefault();
    event.stopPropagation();
    editAt(view, view.file, view.data, offset);
  }, true);
  plugin.registerDomEvent(document, 'paste', event => {
    const view = readingView(event.target);
    if (!view || event.defaultPrevented || !event.clipboardData) return;
    event.preventDefault();
    event.stopPropagation();
    const file = view.file;
    const original = view.data;
    const point = anchor;
    const data = new DataTransfer();
    for (const type of event.clipboardData.types) {
      if (type !== 'Files') data.setData(type, event.clipboardData.getData(type));
    }
    for (const item of event.clipboardData.files) data.items.add(item);
    const offset = original === '' ? 0 : point?.view === view && point.file === file &&
      point.data === view.data && document.getSelection()?.isCollapsed ? point.offset : null;
    editAt(view, file, original, offset, data);
  }, true);
}

module.exports = { installNoteMode, readingOffset, commandClick };
