// Obsidian stores the display width after the alias (wiki) or alt text (Markdown).
function sizedEmbed(original, width) {
  const wiki = original.startsWith('![[');
  const end = wiki ? original.lastIndexOf(']]') : original.indexOf('](');
  if (end < 2 || !original.startsWith('![')) return null;
  const prefix = original.slice(0, end).replace(/\|\d+(?:x\d+)?$/i, '');
  if (!wiki && /^!\[(?:\d+(?:x\d+)?)?$/i.test(prefix)) return '![' + (width || '') + original.slice(end);
  return prefix + (width ? '|' + width : '') + original.slice(end);
}

function sameSource(a, b) {
  const normalize = value => {
    try { return decodeURI(value).replace(/^\.\//, ''); } catch { return value; }
  };
  return normalize(a) === normalize(b);
}

// Use the rendered section and occurrence, never a global filename replacement.
function resizeSection(text, section, src, index, count, width) {
  const lines = text.split('\n');
  const before = lines.slice(0, section.lineStart).join('\n');
  const start = before.length + (section.lineStart ? 1 : 0);
  const block = lines.slice(section.lineStart, section.lineEnd + 1).join('\n');
  const matches = [];
  const embeds = /!\[\[([^\]\n]+)\]\]|!\[(?:\\.|[^\]\\\n])*\]\((<[^>\n]+>|(?:[^\s()\\]|\\.|\([^()\n]*\))+)(?:\s+["'][^\n]*?["'])?\)/g;
  for (const match of block.matchAll(embeds)) {
    const link = match[1]?.split('|')[0] ?? match[2].replace(/^<|>$/g, '');
    if (sameSource(link, src)) matches.push(match);
  }
  if (matches.length !== count || !matches[index]) {
    throw Error('Could not identify this image safely. Resize it in Live Preview instead.');
  }
  const match = matches[index];
  const offset = start + match.index;
  const replacement = sizedEmbed(match[0], width);
  if (!replacement) throw Error('Unsupported image link.');
  return text.slice(0, offset) + replacement + text.slice(offset + match[0].length);
}

function installImageResize(plugin) {
  if (!globalThis.document) return;
  const { vault } = plugin.app;
  const sections = new WeakMap();
  const selector = '.image-embed, img:not(.image-embed img, .emoji, .icon)';
  const source = el => el.getAttribute('src') || el.querySelector('img')?.getAttribute('src');
  plugin.registerMarkdownPostProcessor((container, ctx) => {
    if (plugin.unloading || container.closest('.markdown-source-view, .markdown-embed')) return;
    const section = ctx.getSectionInfo(container);
    if (!section) return;
    sections.set(container, { container, path: ctx.sourcePath, lineStart: section.lineStart, lineEnd: section.lineEnd });
    for (const el of container.querySelectorAll(selector)) {
      if (el.closest('.markdown-embed, a, button')) continue;
      if (!el.hasAttribute('tabindex')) {
        el.tabIndex = 0;
        el.dataset.shResizeFocus = '';
      }
    }
  });

  let active, drag;
  const frame = document.createElement('div');
  frame.className = 'shakthi-image-resize';
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.title = 'Drag to resize. Double-click to reset. Arrow keys adjust width.';
  grip.setAttribute('aria-label', grip.title);
  frame.append(grip);
  const size = document.createElement('output');
  frame.append(size);

  function position() {
    const rect = active.img.getBoundingClientRect();
    Object.assign(frame.style, {
      left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px',
    });
    size.textContent = Math.round(rect.width) + ' px';
  }
  function cancel() {
    if (drag) {
      const { img, style } = drag;
      if (style == null) img.removeAttribute('style');
      else img.setAttribute('style', style);
      drag = null;
    }
    frame.remove();
    active = null;
    delete frame.dataset.dragging;
  }
  function show(event) {
    if (drag || frame.contains(event.target)) return;
    const el = event.target.closest?.(selector);
    if (el && active?.el === el) return;
    if (active) cancel();
    if (!el || !el.closest('.markdown-reading-view, .markdown-preview-view') ||
        el.closest('.markdown-source-view, .markdown-embed, a, button')) return;
    let parent = el;
    while (parent && !sections.has(parent)) parent = parent.parentElement;
    const section = sections.get(parent);
    if (!section) return;
    const img = el.matches('img') ? el : el.querySelector('img');
    if (!img?.clientWidth || !source(el)) return;
    active = { el, img, section };
    document.body.append(frame);
    position();
  }
  function begin() {
    const { el, img, section } = active;
    if (!img.isConnected || !section.container.contains(el)) return null;
    const file = vault.getAbstractFileByPath(section.path);
    if (!file || file.extension !== 'md') return null;
    const src = source(el);
    const peers = [...section.container.querySelectorAll(selector)].filter(node => sameSource(source(node), src));
    const parent = el.parentElement;
    return { img, section, file, src, index: peers.indexOf(el), count: peers.length,
      mtime: file.stat.mtime, style: img.getAttribute('style'), start: img.getBoundingClientRect().width,
      max: Math.max(32, parent.clientWidth || img.clientWidth) };
  }
  function commit(state, width) {
    if (state && width !== Math.round(state.start)) {
      // Keep the new dimensions until Obsidian re-renders the saved section.
      state.previousWidth = state.img.getAttribute('width');
      state.previousHeight = state.img.getAttribute('height');
      if (width) state.img.width = width;
      else state.img.removeAttribute('width');
      state.img.removeAttribute('height');
    }
    cancel();
    if (!state || width === Math.round(state.start)) return;
    plugin.run(async () => {
      try {
        await vault.process(state.file, text => {
          if (plugin.unloading || state.file.stat.mtime !== state.mtime || state.file.path !== state.section.path) {
            throw Error('The note changed. Try resizing the image again.');
          }
          return resizeSection(text, state.section, state.src, state.index, state.count, width);
        });
      } catch (error) {
        for (const [attr, value] of [['width', state.previousWidth], ['height', state.previousHeight]]) {
          if (value == null) state.img.removeAttribute(attr);
          else state.img.setAttribute(attr, value);
        }
        throw error;
      }
    });
  }
  const clamp = (state, width) => Math.max(32, Math.min(state.max, Math.round(width)));
  grip.onpointerdown = event => {
    if (!active || event.button !== 0 || drag) return;
    event.preventDefault();
    drag = begin();
    if (!drag) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.ratio = drag.start / Math.max(1, drag.img.getBoundingClientRect().height);
    grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = event => {
    if (!drag || !grip.hasPointerCapture(event.pointerId)) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.width && Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
    const delta = Math.abs(dy) > Math.abs(dx) ? dy * drag.ratio : dx;
    drag.width = clamp(drag, drag.start + delta);
    frame.dataset.dragging = '';
    drag.img.style.setProperty('width', drag.width + 'px', 'important');
    drag.img.style.setProperty('height', 'auto', 'important');
    position();
  };
  grip.onpointerup = event => {
    if (!drag || !grip.hasPointerCapture(event.pointerId)) return;
    if (drag.width) commit(drag, drag.width);
    else drag = null;
  };
  grip.onlostpointercapture = () => { if (drag) cancel(); };
  grip.ondblclick = () => { if (active) commit(begin(), null); };
  function key(event) {
    if (!active) return;
    if (event.key === 'Escape') { cancel(); return; }
    if (drag || event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
        (event.target !== active.el && event.target !== grip) ||
        !['ArrowLeft', 'ArrowRight', '0'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const state = begin();
    if (!state) return;
    const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : 10);
    commit(state, event.key === '0' ? null : clamp(state, state.start + delta));
  }
  plugin.registerDomEvent(document, 'pointerover', show, true);
  plugin.registerDomEvent(document, 'focusin', show, true);
  plugin.registerDomEvent(document, 'keydown', key, true);
  plugin.registerDomEvent(document, 'scroll', () => { if (!drag && active) cancel(); }, true);
  plugin.registerDomEvent(window, 'resize', cancel);
  plugin.registerDomEvent(window, 'blur', cancel);
  plugin.register(() => {
    cancel();
    for (const el of document.querySelectorAll('[data-sh-resize-focus]')) {
      delete el.dataset.shResizeFocus;
      el.removeAttribute('tabindex');
    }
  });
}

module.exports = { installImageResize, resizeSection };
