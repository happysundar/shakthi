const { execFile } = require('node:child_process');

// PDF.js positions text runs, not paragraphs. Keep the range in DOM reading order.
function pdfParagraph(event) {
  const layer = event.target.closest('.textLayer, .lumen-text-layer');
  if (!layer) return null;
  const lines = [];
  let hit;
  for (const span of layer.querySelectorAll('span')) {
    if (span.querySelector('span') || !span.textContent.trim()) continue;
    const { top, left, right, bottom, height } = span.getBoundingClientRect();
    if (!height || right <= left) continue;
    let line = lines.at(-1);
    if (line && Math.abs(top - line.top) < height * .45 &&
        left >= line.left - height && left - line.right < height * 1.6) {
      line.last = span;
      line.right = Math.max(line.right, right);
    } else {
      line = { first: span, last: span, top, left, right, height };
      lines.push(line);
    }
    if (span.contains(event.target) || (event.clientX >= left && event.clientX <= right &&
        event.clientY >= top && event.clientY <= bottom)) hit = line;
  }
  if (!hit) return null;
  const joins = (a, b) => {
    const h = a.height;
    return b.top - a.top > h * .45 && b.top - a.top <= h * 1.65 &&
      Math.abs(b.height - h) < h * .2 && b.left - a.left < h * .85 &&
      a.left - b.left < h * 2.5 && a.right >= b.right - h * 2;
  };
  let start = lines.indexOf(hit), end = start;
  while (start && joins(lines[start - 1], lines[start])) start--;
  while (end + 1 < lines.length && joins(lines[end], lines[end + 1])) end++;
  return [lines[start].first, lines[end].last];
}

// Also runs inside a webview. Only the gesture result crosses into Obsidian.
function selectParagraph(event, scope, pdf) {
  if (!event.isTrusted || event.button !== 0 || !event.altKey || event.ctrlKey ||
      event.metaKey || event.shiftKey || event.defaultPrevented) return false;
  const target = event.target;
  if (target.isContentEditable || target.closest('a,button,input,textarea,select,[role="button"],[contenteditable=true]')) return false;
  const bounds = pdf?.(event);
  const paragraph = bounds ? bounds[0] : target.closest('p,li,blockquote,h1,h2,h3,h4,h5,h6');
  if (!paragraph || (!bounds && scope && !paragraph.closest(scope)) || !paragraph.textContent.trim()) return false;
  const doc = paragraph.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || !doc.hasFocus()) return false;
  const range = doc.createRange();
  if (bounds) {
    range.setStartBefore(bounds[0]);
    range.setEndAfter(bounds[1]);
  } else range.selectNodeContents(paragraph);
  selection.removeAllRanges();
  selection.addRange(range);
  if (selection.isCollapsed) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

// These helpers also run in the guest document.
function selectedRange(scope) {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed ||
      document.activeElement?.matches('input,textarea,select')) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el || el.isContentEditable || el.closest('button,input,textarea,select') ||
      (scope && !el.closest(scope)) || !selection.toString().trim()) return null;
  return range;
}

function selectionControls(getRange, speak, label, icon, quoteFn, quoteLabel, quoteIcon, canQuote = () => true) {
  const controller = new AbortController();
  const on = (type, fn) => window.addEventListener(type, fn, { capture: true, signal: controller.signal });
  let panel, anchor, previous, dragging = false;
  const close = () => {
    panel?.remove();
    panel = anchor = previous = null;
  };
  function show(event) {
    close();
    const range = getRange();
    if (!range || dragging) return;
    const rect = range.getBoundingClientRect();
    if (!rect.height || rect.bottom < 0 || rect.top > innerHeight) return;
    if (event) {
      if (event.shiftKey || event.defaultPrevented || event.target.closest('a,button,input,textarea,select') ||
          !range.intersectsNode(event.target) || (event.button === 2 && ![...range.getClientRects()].some(r =>
            event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom))) return;
      event.preventDefault();
      event.stopPropagation();
    }
    const saved = anchor = range.cloneRange();
    const source = previous = document.activeElement;
    panel = document.createElement('div');
    panel.className = 'shakthi-speech';
    panel.style.cssText = `all:initial;position:fixed;z-index:2147483647;display:${event ? 'grid' : 'inline-flex'};
      color-scheme:light dark;background:var(--background-primary,Canvas);color:var(--text-normal,CanvasText);
      border:1px solid var(--background-modifier-border,GrayText);border-radius:7px;
      box-shadow:0 2px 8px #0002;max-width:calc(100vw - 10px);overflow:hidden`;
    function action(name, svgMarkup, run) {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = name;
      button.setAttribute('aria-label', name);
      button.style.cssText = `all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;
        justify-content:${event ? 'start' : 'center'};min-height:30px;cursor:pointer;
        font:13px var(--font-interface,system-ui);${event ? 'padding:4px 10px' : 'width:30px'}`;
      if (svgMarkup) {
        const svg = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml').documentElement;
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('aria-hidden', 'true');
        button.append(document.importNode(svg, true));
      }
      if (event) button.append(name);
      const highlight = () => {
        button.style.background = button.matches(':hover,:focus-visible')
          ? 'var(--background-modifier-hover,color-mix(in srgb,currentColor 14%,transparent))' : '';
        button.style.outline = button.matches(':focus-visible') ? '2px solid currentColor' : '';
        button.style.outlineOffset = '-3px';
      };
      button.onmouseenter = button.onmouseleave = button.onfocus = button.onblur = highlight;
      button.onmousedown = e => e.preventDefault();
      button.onclick = e => {
        if (!e.isTrusted || !document.hasFocus()) return;
        e.stopPropagation();
        const text = saved.toString().trim();
        close();
        if (!saved.startContainer.isConnected || saved.collapsed || !text) return;
        source?.focus({ preventScroll: true });
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(saved);
        if (getRange()) run(text);
      };
      panel.append(button);
    }
    action(label, icon, () => speak());
    if (quoteFn && quoteLabel && canQuote(saved)) action(quoteLabel, quoteIcon, text => quoteFn(text));
    if (event) action('Copy', '', () => document.execCommand('copy'));
    document.body.append(panel);
    const x = event ? event.clientX : rect.right - panel.offsetWidth;
    const y = event ? event.clientY : rect.top >= 42 ? rect.top - 38 : rect.bottom + 6;
    panel.style.left = Math.max(4, Math.min(x, innerWidth - panel.offsetWidth - 4)) + 'px';
    panel.style.top = Math.max(4, Math.min(y, innerHeight - panel.offsetHeight - 4)) + 'px';
    if (event) panel.firstChild.focus({ preventScroll: true });
  }
  on('pointerdown', e => {
    if (panel?.contains(e.target)) return;
    close();
    dragging = e.button === 0 && !e.ctrlKey;
  });
  on('pointerup', () => { if (dragging) { dragging = false; show(); } });
  on('pointercancel', () => { dragging = false; });
  on('contextmenu', e => { if (e.isTrusted) show(e); });
  on('selectionchange', () => {
    if (!panel) return;
    const current = getRange();
    if (!current || current.startContainer !== anchor.startContainer || current.startOffset !== anchor.startOffset ||
        current.endContainer !== anchor.endContainer || current.endOffset !== anchor.endOffset) close();
  });
  on('focusin', e => { if (panel && !panel.contains(e.target)) close(); });
  on('keyup', e => {
    if ((e.shiftKey && /^(Arrow|Home|End)/.test(e.key)) || ((e.metaKey || e.ctrlKey) && e.code === 'KeyA')) show();
  });
  on('keydown', e => {
    if (!panel) return;
    if (e.key === 'Escape') {
      const source = previous;
      close();
      source?.focus({ preventScroll: true });
    }
    else if (panel.contains(e.target) && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const prevKey = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      const next = e.key === 'Home' ? panel.firstChild : e.key === 'End' ? panel.lastChild :
        prevKey ? (e.target.previousElementSibling || panel.lastChild) : (e.target.nextElementSibling || panel.firstChild);
      next.focus({ preventScroll: true });
    }
  });
  on('scroll', close);
  on('resize', close);
  on('blur', e => { if (e.target === window) { dragging = false; close(); } });
  return () => { controller.abort(); close(); };
}

function waitForClick(select, controls, getRange, label, icon, quoteLabel, quoteIcon) {
  window.__shakthiStopSpeechClick?.();
  return new Promise(resolve => {
    const finish = result => {
      dispose();
      window.removeEventListener('click', click, true);
      delete window.__shakthiStopSpeechClick;
      resolve(result);
    };
    const click = event => { if (select(event)) finish(true); };
    const dispose = controls(
      getRange,
      () => finish(true),
      label,
      icon,
      quoteLabel ? text => finish({ action: 'quote', text: String(text || '').slice(0, 8000) }) : null,
      quoteLabel,
      quoteIcon,
    );
    window.__shakthiStopSpeechClick = () => finish(false);
    window.addEventListener('click', click, true);
  });
}

const shortcut = `tell application "System Events"
  if (bundle identifier of (first application process whose frontmost is true)) is not "md.obsidian" then
    return "not-frontmost"
  end if
  key code 0 using {option down}
end tell`;

function play(run = execFile) {
  return new Promise((resolve, reject) => {
    run('/usr/bin/osascript', ['-e', shortcut], { timeout: 10000 }, (error, stdout) => {
      if (error) reject(new Error('Could not send ⌥A. Check Obsidian’s Accessibility and Automation permissions in System Settings.', { cause: error }));
      else if (stdout?.trim() === 'not-frontmost') reject(new Error('Obsidian lost focus before sending ⌥A.'));
      else resolve();
    });
  });
}

function installSpeechify(plugin) {
  if (process.platform !== 'darwin' || !globalThis.document) return;
  const { getIcon, Notice } = require('obsidian');
  const { workspace } = plugin.app;
  const attached = new Map();
  const actions = new Map();
  const label = 'Read aloud with Speechify';
  const quoteLabel = 'Quote in study note';
  const serializeIcon = name => {
    const el = getIcon(name);
    return el ? new XMLSerializer().serializeToString(el) : '<svg xmlns="http://www.w3.org/2000/svg"/>';
  };
  const icon = serializeIcon('volume-2');
  const quoteIcon = serializeIcon('quote');
  const markdown = '.markdown-reading-view, .markdown-preview-view';
  const scope = `${markdown}, .textLayer, .lumen-text-layer, .pdfViewer, .lumen-page`;
  const script = `(${waitForClick})(${selectParagraph},${selectionControls},${selectedRange},${JSON.stringify(label)},${JSON.stringify(icon)},${JSON.stringify(quoteLabel)},${JSON.stringify(quoteIcon)})`;
  const speak = () => plugin.run(() => play());
  const quoteHost = text => {
    const view = workspace.activeLeaf?.view;
    if (view && plugin.quoteSelection) plugin.quoteSelection(view, text);
  };
  // The selection can be in a different pane from the active leaf.
  const canQuote = range => {
    const node = range.commonAncestorContainer;
    const el = node.nodeType === 1 ? node : node.parentElement;
    return !el.closest('.sh-note-mode');
  };
  const dispose = selectionControls(() => selectedRange(scope), speak, label, icon, quoteHost, quoteLabel, quoteIcon, canQuote);
  const onClick = event => {
    if (selectParagraph(event, markdown, pdfParagraph)) speak();
  };
  document.addEventListener('click', onClick, true);
  const guestFor = view => view.wv || (view.getViewType() === 'webviewer' && view.contentEl?.querySelector('webview'));
  async function read(view) {
    const guest = guestFor(view);
    if (guest) {
      guest.focus();
      const ready = await guest.executeJavaScript(`document.hasFocus() && !!(${selectedRange})()`);
      if (ready === true && guest.isConnected && workspace.activeLeaf?.view === view && !plugin.unloading) return play();
    } else if (view.getMode?.() === 'source' && view.editor?.getSelection().trim()) {
      view.editor.focus();
      if (document.hasFocus()) return play();
    } else {
      const range = selectedRange(scope);
      if (range && view.contentEl.contains(range.commonAncestorContainer) && document.hasFocus()) return play();
    }
    new Notice('Select text first, or Option-click a paragraph to read it aloud.');
  }
  function addAction(view) {
    if (actions.get(view)?.isConnected) return;
    const run = () => plugin.run(() => read(view));
    const toolbar = view.contentEl?.querySelector('.shakthi-browser-toolbar');
    const button = toolbar ? view.button(toolbar, label, run, 'volume-2') :
      view.addAction('volume-2', label, run);
    if (toolbar) toolbar.querySelector('.sh-link')?.before(button);
    else if (view.getViewType() === 'webviewer') {
      view.contentEl.querySelector('.webviewer-toolbar, .webviewer-header, .webviewer-navbar')?.append(button);
    }
    button.classList.add('shakthi-speech-action');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.tabIndex = 0;
    if (button.tagName !== 'BUTTON') {
      button.setAttribute('role', 'button');
      button.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) run();
      }, true);
    }
    button.addEventListener('mousedown', event => event.preventDefault());
    actions.set(view, button);
  }
  const sync = () => {
    if (plugin.unloading) return;
    const guests = new Set();
    const readers = new Set();
    workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (leaf.isDeferred || !view?.addAction) return;
      if (!['markdown', 'pdf', 'webviewer', 'shakthi-web-view'].includes(view.getViewType()) &&
          view.file?.extension !== 'pdf') return;
      readers.add(view);
      addAction(view);
    });
    for (const [view, button] of actions) {
      if (readers.has(view)) continue;
      button.remove();
      actions.delete(view);
    }
    for (const type of ['webviewer', 'shakthi-web-view']) {
      for (const { view } of workspace.getLeavesOfType(type)) {
        const guest = guestFor(view);
        if (!guest || !guest.executeJavaScript) continue;
        guests.add(guest);
        if (attached.has(guest)) continue;
        let lastClick = 0;
        const listen = async () => {
          let result;
          try { result = await guest.executeJavaScript(script); }
          catch { return; } // A new document re-arms on dom-ready.
          if (!result || attached.get(guest) !== listen || plugin.unloading) return;
          if (result && typeof result === 'object' && result.action === 'quote') {
            void listen();
            if (guest.isConnected && plugin.quoteSelection) plugin.quoteSelection(view, result.text);
            return;
          }
          if (result !== true) return;
          const now = Date.now();
          if (now - lastClick < 400) {
            setTimeout(() => { if (attached.get(guest) === listen) void listen(); }, 400);
            return;
          }
          lastClick = now;
          void listen();
          if (guest.isConnected && workspace.activeLeaf?.view === view && document.activeElement === guest) speak();
        };
        attached.set(guest, listen);
        guest.addEventListener('dom-ready', listen);
        void listen();
      }
    }
    for (const guest of attached.keys()) if (!guests.has(guest)) detach(guest);
  };
  function detach(guest) {
    guest.removeEventListener('dom-ready', attached.get(guest));
    attached.delete(guest);
    if (guest.isConnected) guest.executeJavaScript('window.__shakthiStopSpeechClick?.()').catch(() => {});
  }
  workspace.onLayoutReady(sync);
  plugin.registerEvent(workspace.on('editor-menu', (menu, editor, view) => {
    if (view?.getMode?.() !== 'source' || !editor.getSelection().trim()) return;
    menu.addItem(item => item.setTitle(label).setIcon('volume-2').onClick(() => plugin.run(() => read(view))));
  }));
  plugin.registerEvent(workspace.on('file-open', sync));
  plugin.registerEvent(workspace.on('layout-change', sync));
  plugin.registerEvent(workspace.on('active-leaf-change', sync));
  plugin.register(() => {
    dispose();
    for (const button of actions.values()) button.remove();
    document.removeEventListener('click', onClick, true);
    for (const guest of attached.keys()) detach(guest);
  });
}

module.exports = { installSpeechify, selectParagraph, pdfParagraph, play, selectedRange, selectionControls, waitForClick };
