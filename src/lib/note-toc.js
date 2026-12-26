function cleanInlineText(raw) {
  if (!raw) return '';
  let s = String(raw);
  // Strip Markdown links [label](<url>) or [label](url) -> label
  s = s.replace(/\[([^\]]+)\]\((?:<[^>]*>|[^)]*)\)/g, '$1');
  // Strip wiki links [[path|label]] -> label, [[path]] -> path
  s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1');
  // Strip highlight color prefixes like =={yellow}text== -> text
  s = s.replace(/==(?:\{[\w-]+\})?([\s\S]*?)==/g, '$1');
  // Strip bold, italic, code, strikethrough markers
  s = s.replace(/(\*\*|__|~~|`)/g, '');
  s = s.replace(/(^|[\s(])\*(\S(?:.*?\S)?)\*(?=$|[\s).,!?:;])/g, '$1$2');
  s = s.replace(/(^|[\s(])_(\S(?:.*?\S)?)_(?=$|[\s).,!?:;])/g, '$1$2');
  return s.replace(/\s+/g, ' ').trim();
}

const VIDEO_EXT = /^(mp4|mov|webm|m4v|ogv|mkv)$/i;
const AUDIO_EXT = /^(mp3|wav|m4a|ogg|flac|aac|opus)$/i;
const IMAGE_EXT = /^(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

function mediaCategory(ext) {
  if (VIDEO_EXT.test(ext)) return 'video';
  if (AUDIO_EXT.test(ext)) return 'audio';
  if (IMAGE_EXT.test(ext)) return 'image';
  return null;
}

function cleanMediaStem(stem, noteTitle = '') {
  let s = String(stem || '').trim();
  try { s = decodeURIComponent(s); } catch {}
  s = s.replace(/\.[^.]+$/, '').trim();
  if (!s) return '';
  if (noteTitle) {
    const escaped = noteTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const notePrefix = new RegExp('^' + escaped + '\\s*[-–—:]\\s*', 'i');
    if (notePrefix.test(s) && s.replace(notePrefix, '').trim()) {
      s = s.replace(notePrefix, '').trim();
    }
  }
  const chPrefix = /^chapter\s+\d+\s*[-–—:]\s*/i;
  if (chPrefix.test(s) && s.replace(chPrefix, '').trim()) {
    s = s.replace(chPrefix, '').trim();
  }
  return s;
}

function isGenericImageStem(stem) {
  return /^(pasted[ _-]image[ _-]\d+|pasted-\d+-\d+|image-[0-9a-f]{8,}|shakthi-video-[0-9a-f-]+|img[_-]\d+|screenshot[_ -]\d+)/i.test(stem.trim());
}

function parseEmbedsInLine(line) {
  const results = [];
  // Wiki embeds: ![[path|alias]]
  const wikiRe = /!\[\[([^\]\n]+)\]\]/g;
  let match;
  while ((match = wikiRe.exec(line)) !== null) {
    const inner = match[1];
    const pipeIdx = inner.indexOf('|');
    const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).split('#')[0].trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : '';
    const extMatch = /\.([a-z0-9]+)$/i.exec(rawTarget);
    if (!extMatch) continue;
    const ext = extMatch[1].toLowerCase();
    const category = mediaCategory(ext);
    if (!category) continue;
    results.push({ rawTarget, alias, ext, category, ch: match.index });
  }
  // Markdown embeds: ![alt](<url>) or ![alt](url)
  const mdRe = /!\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^)\s\n]+))(?:\s+"[^"]*")?\)/g;
  while ((match = mdRe.exec(line)) !== null) {
    const alias = match[1].trim();
    const rawUrl = (match[2] || match[3] || '').split('#')[0].split('?')[0].trim();
    let decoded = rawUrl;
    try { decoded = decodeURIComponent(rawUrl); } catch {}
    const extMatch = /\.([a-z0-9]+)$/i.exec(decoded);
    if (!extMatch) continue;
    const ext = extMatch[1].toLowerCase();
    const category = mediaCategory(ext);
    if (!category) continue;
    results.push({ rawTarget: decoded, alias, ext, category, ch: match.index });
  }
  return results.sort((a, b) => a.ch - b.ch);
}

function lookAheadImageCaption(lines, index, fenceRe) {
  for (let i = index + 1; i < Math.min(lines.length, index + 4); i++) {
    const next = lines[i].trim();
    if (!next) continue;
    if (fenceRe.test(next) || /^#{1,6}\s/.test(next) || /^!\[\[|^!\[/.test(next) || /^>\s*\[!/.test(next)) break;
    // Video stamp link: [⏱ 01:23 - Title](<url>)
    const stampMatch = /^\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)$/.exec(next);
    if (stampMatch) {
      return cleanInlineText(stampMatch[1].replace(/^⏱\s*/, ''));
    }
    // Italic caption: *Figure 4.4 ...* or _Figure 4.4 ..._
    const captionMatch = /^(?:\*([^*\n]+)\*|_([^_\n]+)_)$/.exec(next);
    if (captionMatch) {
      return cleanInlineText(captionMatch[1] || captionMatch[2]);
    }
    break;
  }
  return '';
}

function parseNoteOutline(markdown, noteTitle = '') {
  const text = String(markdown || '');
  const lines = text.split(/\r?\n/);
  const headings = [];
  const media = [];
  const items = [];
  const offsets = [];
  let pos = 0;
  for (let i = 0; i < lines.length; i++) {
    offsets.push(pos);
    pos += lines[i].length + 1;
  }

  let i = 0;
  if (lines[0]?.trim() === '---') {
    let end = 1;
    while (end < lines.length && lines[end].trim() !== '---' && lines[end].trim() !== '...') end++;
    if (end < lines.length) i = end + 1;
  }

  const fenceRe = /^\s*(```|~~~)/;
  let inFence = false;
  let currentHeading = null;
  const headingStack = [];
  let untitledImageCount = 0;

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (fenceRe.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    // 1. Heading (# to ######) outside blockquotes
    const hMatch = /^(#{1,6})[ \t]+(.+?)[ \t]*#*$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const title = cleanInlineText(hMatch[2]) || 'Untitled section';
      while (headingStack.length && headingStack.at(-1).level >= level) headingStack.pop();
      const entry = {
        kind: 'heading',
        level,
        title,
        line: i,
        offset: offsets[i],
        mediaCount: 0,
        calloutCount: 0,
      };
      headingStack.push(entry);
      currentHeading = entry;
      headings.push(entry);
      items.push(entry);
      continue;
    }

    // 2. Callout header (> [!kind|meta] Title)
    const cMatch = /^\s*>[ \t]*\[!([\w-]+)(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/.exec(line);
    if (cMatch) {
      const calloutType = cMatch[1].toLowerCase();
      const rawTitle = cleanInlineText(cMatch[3]);
      const kindLabel = calloutType.charAt(0).toUpperCase() + calloutType.slice(1);
      const title = rawTitle || kindLabel;
      const depth = currentHeading ? Math.min(6, currentHeading.level + 1) : 2;
      for (const h of headingStack) h.calloutCount++;
      const entry = {
        kind: 'callout',
        calloutType,
        kindLabel,
        title,
        hasExplicitTitle: Boolean(rawTitle),
        level: depth,
        section: currentHeading?.title || null,
        line: i,
        offset: offsets[i],
      };
      items.push(entry);
      continue;
    }

    // 3. Embedded media (videos, audio, images)
    const embeds = parseEmbedsInLine(line);
    for (const embed of embeds) {
      const fileName = embed.rawTarget.split('/').pop() || embed.rawTarget;
      const rawStem = fileName.replace(/\.[^.]+$/, '');
      const hasDescriptiveAlias = Boolean(embed.alias && !/^\d+(?:x\d+)?$/i.test(embed.alias));
      let title = '';
      if (hasDescriptiveAlias) {
        title = cleanInlineText(embed.alias);
      } else if (embed.category === 'image') {
        const caption = lookAheadImageCaption(lines, i, fenceRe);
        if (caption) {
          title = caption;
        } else if (!isGenericImageStem(rawStem)) {
          title = cleanMediaStem(rawStem, noteTitle);
        } else {
          untitledImageCount++;
          title = `Figure ${untitledImageCount}`;
        }
      } else {
        title = cleanMediaStem(rawStem, noteTitle) || fileName;
      }
      if (title.length > 84) title = title.slice(0, 81).trimEnd() + '…';
      if (currentHeading) currentHeading.mediaCount++;
      const entry = {
        kind: 'media',
        category: embed.category,
        ext: embed.ext.toUpperCase(),
        title,
        rawTarget: embed.rawTarget,
        section: currentHeading?.title || null,
        level: currentHeading ? Math.min(6, currentHeading.level + 1) : 1,
        line: i,
        offset: offsets[i],
      };
      media.push(entry);
      items.push(entry);
    }
  }

  return { headings, media, items };
}

function activeOutlineItem(items, activeLine) {
  if (!items?.length || !Number.isFinite(activeLine)) return null;
  let current = items[0];
  for (const item of items) {
    if (item.line <= activeLine) current = item;
    else break;
  }
  return current;
}

function navigateToOutlineItem(view, item) {
  if (!view || !item) return;
  const line = Math.max(0, Number(item.line) || 0);
  if (view.getMode?.() === 'preview') {
    const renderer = view.previewMode?.renderer;
    const sections = renderer?.sections;
    const section = sections?.find(s => Number.isFinite(s.lineStart) && Number.isFinite(s.lineEnd) &&
      s.lineStart <= line && line <= s.lineEnd) ||
      sections?.filter(s => Number.isFinite(s.lineStart) && s.lineStart <= line).pop();
    if (section?.el?.isConnected) {
      let target = section.el;
      if (item.kind === 'heading') {
        target = section.el.querySelector('h1,h2,h3,h4,h5,h6') || section.el;
      } else if (item.kind === 'callout') {
        target = section.el.querySelector('.callout') || section.el;
      } else if (item.kind === 'media') {
        target = section.el.querySelector('video,audio,img,.internal-embed') || section.el;
      }
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      flashTarget(target);
      return;
    }
    view.currentMode?.applyScroll?.(line);
    return;
  }
  const editor = view.editor;
  if (!editor) return;
  const pos = { line, ch: 0 };
  editor.setCursor?.(pos);
  editor.scrollIntoView?.({ from: pos, to: pos }, true);
  editor.focus?.();
}

function flashTarget(el) {
  if (!el?.classList) return;
  el.classList.remove('sh-toc-flash');
  void el.offsetWidth;
  el.classList.add('sh-toc-flash');
  setTimeout(() => el.classList.remove('sh-toc-flash'), 1200);
}

function currentViewLine(view) {
  if (!view) return 0;
  if (view.getMode?.() === 'preview') {
    const scroll = view.currentMode?.getScroll?.();
    return Number.isFinite(scroll) ? Math.max(0, Math.floor(scroll)) : 0;
  }
  const editor = view.editor;
  if (!editor) return 0;
  const cursor = editor.getCursor?.();
  return Number.isFinite(cursor?.line) ? cursor.line : 0;
}

function mediaIconName(category) {
  if (category === 'video') return 'video';
  if (category === 'audio') return 'audio-lines';
  return 'image';
}

function createTocController(plugin, setIcon) {
  let openState = null;

  function close(restoreFocus = false) {
    if (!openState) return;
    const { popover, trigger, wrap, cleanup } = openState;
    openState = null;
    cleanup();
    popover.remove();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.classList.remove('is-active');
    wrap?.classList.remove('is-open');
    if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
  }

  function positionPopover(trigger, popover, view) {
    const rect = trigger.getBoundingClientRect();
    const paneRect = view?.containerEl?.getBoundingClientRect?.() || { left: 8, right: window.innerWidth - 8, bottom: window.innerHeight - 8 };
    const availableWidth = Math.max(220, paneRect.right - paneRect.left - 16);
    const width = Math.min(356, availableWidth, window.innerWidth - 16);
    popover.style.width = width + 'px';
    const maxH = Math.max(200, Math.min(500, (paneRect.bottom || window.innerHeight) - rect.bottom - 12));
    popover.style.maxHeight = maxH + 'px';
    if (!popover.parentElement?.classList?.contains('sh-toc-wrap')) {
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      popover.style.left = left + 'px';
      popover.style.top = Math.round(rect.bottom - 1) + 'px';
    }
  }

  function toggle(view, trigger, wrap = trigger.parentElement) {
    if (openState?.trigger === trigger) {
      close(true);
      return;
    }
    close(false);
    const doc = trigger.ownerDocument || document;
    const markdown = view.getMode?.() === 'source' && view.editor?.getValue
      ? view.editor.getValue()
      : (view.data ?? '');
    const noteTitle = view.file?.basename || '';
    const { headings, media, items } = parseNoteOutline(markdown, noteTitle);
    const active = activeOutlineItem(items, currentViewLine(view));

    const popover = doc.createElement('div');
    popover.className = 'sh-toc-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Table of contents');

    const head = doc.createElement('div');
    head.className = 'sh-toc-head';
    const titleEl = doc.createElement('strong');
    titleEl.textContent = 'Table of contents';
    const metaEl = doc.createElement('small');
    const summaryParts = [];
    if (headings.length) summaryParts.push(headings.length + (headings.length === 1 ? ' section' : ' sections'));
    if (media.length) summaryParts.push(media.length + ' media');
    metaEl.textContent = summaryParts.join(' · ') || 'Empty note';
    head.append(titleEl, metaEl);
    popover.append(head);

    const scrollBody = doc.createElement('div');
    scrollBody.className = 'sh-toc-body';
    popover.append(scrollBody);

    const activate = item => {
      close(false);
      navigateToOutlineItem(view, item);
    };

    if (!items.length) {
      const empty = doc.createElement('p');
      empty.className = 'sh-toc-empty';
      empty.textContent = 'Add a heading (#), callout, or embedded video/image to build this note’s table of contents.';
      scrollBody.append(empty);
    } else {
      if (media.length) {
        const shelf = doc.createElement('section');
        shelf.className = 'sh-toc-shelf';
        shelf.setAttribute('aria-label', 'Embedded videos and media');
        const shelfHead = doc.createElement('div');
        shelfHead.className = 'sh-toc-shelf-title';
        const shelfLabel = doc.createElement('span');
        const videoCount = media.filter(m => m.category === 'video').length;
        shelfLabel.textContent = videoCount === media.length && videoCount > 0
          ? `Embedded videos (${videoCount})`
          : `Embedded videos & media (${media.length})`;
        shelfHead.append(shelfLabel);
        shelf.append(shelfHead);

        const shelfList = doc.createElement('div');
        shelfList.className = 'sh-toc-shelf-list';
        for (const m of media) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'sh-toc-media-btn';
          btn.dataset.category = m.category;
          btn.title = m.section ? `${m.title} · § ${m.section}` : m.title;
          if (active === m) btn.setAttribute('aria-current', 'true');
          const iconSpan = doc.createElement('span');
          iconSpan.className = 'sh-toc-icon';
          iconSpan.setAttribute('aria-hidden', 'true');
          setIcon?.(iconSpan, mediaIconName(m.category));
          const textSpan = doc.createElement('span');
          textSpan.className = 'sh-toc-item-title';
          textSpan.textContent = m.title;
          btn.append(iconSpan, textSpan);
          if (m.section) {
            const sec = doc.createElement('small');
            sec.className = 'sh-toc-media-section';
            sec.textContent = '§ ' + m.section;
            btn.append(sec);
          } else {
            const badge = doc.createElement('small');
            badge.className = 'sh-toc-badge';
            badge.textContent = m.ext;
            btn.append(badge);
          }
          btn.onclick = () => activate(m);
          shelfList.append(btn);
        }
        shelf.append(shelfList);
        scrollBody.append(shelf);
      }

      const outlineItems = items.filter(it => it.kind === 'heading' || it.kind === 'callout');
      if (outlineItems.length) {
        const list = doc.createElement('div');
        list.className = 'sh-toc-list';
        const minHeadingLevel = headings.length ? Math.min(...headings.map(h => h.level)) : 1;
        for (const item of outlineItems) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'sh-toc-row';
          btn.dataset.kind = item.kind;
          btn.title = item.title;
          const depth = Math.max(1, Math.min(5, item.level - minHeadingLevel + 1));
          btn.dataset.depth = String(depth);
          if (active === item) btn.setAttribute('aria-current', 'true');

          if (item.kind === 'heading') {
            const lvl = doc.createElement('span');
            lvl.className = 'sh-toc-lvl';
            lvl.textContent = 'H' + item.level;
            const textSpan = doc.createElement('span');
            textSpan.className = 'sh-toc-item-title';
            textSpan.textContent = item.title;
            btn.append(lvl, textSpan);
            if (item.mediaCount > 0) {
              const badge = doc.createElement('small');
              badge.className = 'sh-toc-count';
              badge.textContent = item.mediaCount + (item.mediaCount === 1 ? ' media' : ' media');
              btn.append(badge);
            }
          } else {
            const iconSpan = doc.createElement('span');
            iconSpan.className = 'sh-toc-icon';
            iconSpan.setAttribute('aria-hidden', 'true');
            setIcon?.(iconSpan, 'message-square-quote');
            const textSpan = doc.createElement('span');
            textSpan.className = 'sh-toc-item-title';
            textSpan.textContent = item.title;
            const kindBadge = doc.createElement('small');
            kindBadge.className = 'sh-toc-callout-kind';
            kindBadge.textContent = item.kindLabel;
            btn.append(iconSpan, textSpan, kindBadge);
          }
          btn.onclick = () => activate(item);
          list.append(btn);
        }
        scrollBody.append(list);
      }
    }

    (wrap?.classList?.contains('sh-toc-wrap') ? wrap : doc.body).append(popover);
    trigger.setAttribute('aria-expanded', 'true');
    trigger.classList.add('is-active');
    wrap?.classList?.add('is-open');
    positionPopover(trigger, popover, view);

    const controller = new AbortController();
    const { signal } = controller;
    const onPointerDown = event => {
      if (popover.contains(event.target) || trigger.contains(event.target)) return;
      close(false);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (!popover.contains(event.target)) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const buttons = [...popover.querySelectorAll('button')];
        if (!buttons.length) return;
        event.preventDefault();
        const idx = buttons.indexOf(event.target);
        const next = event.key === 'Home' ? buttons[0]
          : event.key === 'End' ? buttons.at(-1)
          : event.key === 'ArrowDown' ? buttons[(idx + 1) % buttons.length]
          : buttons[(idx - 1 + buttons.length) % buttons.length];
        next?.focus({ preventScroll: false });
      }
    };
    const onResize = () => {
      if (!trigger.isConnected) return close(false);
      positionPopover(trigger, popover, view);
    };
    doc.addEventListener('pointerdown', onPointerDown, { capture: true, signal });
    doc.addEventListener('keydown', onKeyDown, { capture: true, signal });
    window.addEventListener('resize', onResize, { signal });

    openState = {
      view,
      trigger,
      wrap,
      popover,
      cleanup: () => controller.abort(),
    };
    const firstCurrent = popover.querySelector('[aria-current="true"]') || popover.querySelector('button');
    firstCurrent?.focus({ preventScroll: true });
  }

  return { toggle, close, isOpenFor: view => openState?.view === view };
}

module.exports = {
  cleanInlineText,
  cleanMediaStem,
  parseNoteOutline,
  activeOutlineItem,
  navigateToOutlineItem,
  createTocController,
};
