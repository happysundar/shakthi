const { randomUUID, createHash } = require('node:crypto');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const positiveNumber = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const validTime = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function parseUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

function isYouTube(url) {
  return /(^|\.)(youtube(?:-nocookie)?\.com|youtu\.be)$/.test(url.hostname);
}

function formatTimestamp(seconds) {
  const value = validTime(seconds) ? Math.floor(seconds) : 0;
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor(value / 60) % 60;
  const remaining = String(value % 60).padStart(2, '0');
  return (hours ? hours + ':' : '') + String(minutes).padStart(2, '0') + ':' + remaining;
}

function parseTimestampFromUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  const fragment = new URLSearchParams(parsed.hash.slice(1));
  const stamp = fragment.get('shakthi-t');
  const raw = stamp ?? (isYouTube(parsed) ? parsed.searchParams.get('t') ?? fragment.get('t') : null);
  if (raw == null) return null;
  if (/^\d+(\.\d+)?s?$/.test(raw)) return Number.parseFloat(raw);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(raw);
  if (!match || !raw) return null;
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
}

function rewriteYouTubeTimestampUrl(url, seconds) {
  const parsed = parseUrl(url);
  if (!parsed || !isYouTube(parsed) || !validTime(seconds)) return url;
  parsed.searchParams.set('t', String(Math.floor(seconds)));
  const fragment = new URLSearchParams(parsed.hash.slice(1));
  if (fragment.has('t')) {
    fragment.delete('t');
    parsed.hash = fragment.toString();
  }
  return parsed.href;
}

function chapterKey(url) {
  const parsed = parseUrl(url);
  if (!parsed) return null;
  if (isYouTube(parsed)) parsed.searchParams.delete('t');
  parsed.hash = '';
  return parsed.href;
}

function authUrl(url) {
  // Loaded lazily so webview and memory can use each other's helpers.
  const { isAuthUrl } = require('./webview');
  return isAuthUrl(url.href) || /\/authorize(?:\/|$)/i.test(url.pathname);
}

function readPage() {
  const root = document.scrollingElement || document.documentElement;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const candidates = new Set([document.activeElement]);
  for (const horizontal of [0.5, 0.32, 0.68]) {
    for (const vertical of [0.25, 0.5, 0.75]) {
      let element = document.elementFromPoint(viewportWidth * horizontal, viewportHeight * vertical);
      while (element) {
        candidates.add(element);
        element = element.parentElement;
      }
    }
  }
  let container = root;
  let bestScore = 0;
  for (const element of candidates) {
    if (!element || element === root || element === document.body) continue;
    if (!/auto|scroll|overlay/.test(getComputedStyle(element).overflowY)) continue;
    if (element.scrollHeight - element.clientHeight < 8) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < viewportWidth * 0.18 || rect.height < viewportHeight * 0.24) continue;
    const centered = rect.left <= viewportWidth / 2 && rect.right >= viewportWidth / 2;
    const score = rect.width * rect.height * (element.scrollTop > 0 ? 3 : 1) * (centered ? 2 : 1);
    if (score > bestScore) {
      bestScore = score;
      container = element;
    }
  }

  function getSelector(element) {
    if (element === root) return null;
    const parts = [];
    while (element && element !== root) {
      if (element.id) {
        parts.unshift('#' + CSS.escape(element.id));
        break;
      }
      const siblings = Array.from(element.parentElement?.children || [])
        .filter(sibling => sibling.localName === element.localName);
      const index = siblings.indexOf(element) + 1;
      parts.unshift(element.localName + (siblings.length > 1 ? ':nth-of-type(' + index + ')' : ''));
      element = element.parentElement;
    }
    return parts.join(' > ');
  }

  const top = container === root ? 0 : Math.max(0, container.getBoundingClientRect().top + container.clientTop);
  const bottom = container === root ? viewportHeight : Math.min(viewportHeight, top + container.clientHeight);
  const anchorTypes = 'h1,h2,h3,h4,h5,h6,p,li,pre';
  let anchor = null;
  let distance = Infinity;
  for (const element of container.querySelectorAll(anchorTypes)) {
    const rect = element.getBoundingClientRect();
    if (!rect.width || rect.bottom <= top || rect.top >= bottom || !element.textContent.trim()) continue;
    const offset = Math.abs(rect.top - top);
    if (offset < distance) {
      distance = offset;
      anchor = element;
    }
  }

  const videos = Array.from(document.querySelectorAll('video')).filter(item => {
    const src = item.currentSrc || item.src || '';
    if (/feature_demos/i.test(src)) return false;
    const r = item.getBoundingClientRect?.();
    if (r && (r.width === 0 || r.height === 0)) return false;
    return true;
  });
  const video = videos.find(item => !item.paused && !item.ended) ||
    videos.find(item => item.getBoundingClientRect?.().width > 0) || videos[0];
  const scrollTop = Math.max(0, container.scrollTop);
  const range = Math.max(0, container.scrollHeight - container.clientHeight);
  return {
    scrollState: {
      ratio: range ? Math.min(1, scrollTop / range) : 0,
      scrollTop,
      selector: getSelector(container),
      anchorId: anchor?.id || null,
      textSnippet: anchor?.textContent.trim().replace(/\s+/g, ' ').slice(0, 160) || null,
      anchorOffset: anchor ? anchor.getBoundingClientRect().top - top : null,
      scrollRange: range,
    },
    videoTime: video?.currentTime || 0,
    videoPlaying: !!video && !video.paused && !video.ended && video.readyState >= 2,
    videoPresent: !!video,
    restoring: !!window.__shakthiPositionRestore,
    pageUrl: location.href,
    navigationStartedAt: performance.timeOrigin,
  };
}

function restorePage(scroll, videoTime, expectedUrl, useFurthest) {
  if (location.href !== expectedUrl) return;
  const prior = window.__shakthiPositionRestore;
  prior?.cancel();
  const state = { cancel: null };
  let cancelled = false;
  let videoRestored = false;
  const timers = [];
  const userAction = event => {
    if (!event.isTrusted) return;
    if (event.type === 'keydown' && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
    state.cancel();
  };
  const events = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
  state.cancel = () => {
    cancelled = true;
    for (const timer of timers) clearTimeout(timer);
    for (const type of events) window.removeEventListener(type, userAction, true);
    if (window.__shakthiPositionRestore === state) delete window.__shakthiPositionRestore;
  };
  window.__shakthiPositionRestore = state;
  for (const type of events) window.addEventListener(type, userAction, { capture: true, passive: true });

  function restore() {
    if (cancelled || location.href !== expectedUrl) return state.cancel();
    if (scroll) {
      const root = document.scrollingElement || document.documentElement;
      let container = root;
      if (scroll.selector) {
        try { container = document.querySelector(scroll.selector) || root; } catch {}
      }
      let anchor = scroll.anchorId && document.getElementById(scroll.anchorId);
      if (anchor && !container.contains(anchor)) anchor = null;
      if (!anchor && scroll.textSnippet) {
        anchor = Array.from(container.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,pre'))
          .find(element => element.textContent.trim().replace(/\s+/g, ' ').startsWith(scroll.textSnippet));
      }
      const range = Math.max(0, container.scrollHeight - container.clientHeight);
      let top = Number.isFinite(scroll.ratio) ? range * scroll.ratio : scroll.scrollTop;
      if ((!Number.isFinite(scroll.scrollRange) || Math.abs(range - scroll.scrollRange) < 32)
        && Number.isFinite(scroll.scrollTop) && scroll.scrollTop <= range) top = scroll.scrollTop;
      if (anchor && Number.isFinite(scroll.anchorOffset)) {
        const viewportTop = container === root ? 0 : Math.max(0, container.getBoundingClientRect().top + container.clientTop);
        top = container.scrollTop + anchor.getBoundingClientRect().top - viewportTop - scroll.anchorOffset;
      }
      if (Number.isFinite(top)) container.scrollTo({ top: Math.max(0, Math.min(range, top)), behavior: 'instant' });
    }
    if (!useFurthest && !videoRestored && Number.isFinite(videoTime)) {
      const videos = Array.from(document.querySelectorAll('video'));
      const video = videos.find(element => !element.paused && !element.ended) ||
        videos.find(element => element.getBoundingClientRect().width > 0) || videos[0];
      if (video?.readyState >= 1) {
        video.currentTime = Math.min(videoTime, Number.isFinite(video.duration) ? video.duration : videoTime);
        videoRestored = true;
      }
    }
  }
  for (const ms of useFurthest ? [0, 250, 900, 1800] : [250, 900, 1800]) timers.push(setTimeout(restore, ms));
  timers.push(setTimeout(state.cancel, 1850));
}

function readVideoFrame() {
  const videos = Array.from(document.querySelectorAll('video'));
  const video = videos.find(element => !element.paused && !element.ended) ||
    videos.find(element => element.getBoundingClientRect().width > 0) || videos[0];
  if (!video || video.mediaKeys || !video.videoWidth || !video.videoHeight) return null;
  const bounds = video.getBoundingClientRect();
  const x = Math.max(0, Math.floor(bounds.left));
  const y = Math.max(0, Math.floor(bounds.top));
  const width = Math.min(window.innerWidth, Math.ceil(bounds.right)) - x;
  const height = Math.min(window.innerHeight, Math.ceil(bounds.bottom)) - y;
  const rect = width > 0 && height > 0 ? { x, y, width, height } : null;
  let png = null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    png = canvas.toDataURL('image/png');
  } catch {}
  return { time: video.currentTime, png, rect, url: location.href };
}

function script(fn, ...args) {
  return '(' + fn.toString() + ')(' + args.map(arg => JSON.stringify(arg) ?? 'null').join(',') + ')';
}

function samePosition(a, b) {
  return a && b && ['ratio', 'scrollTop', 'selector', 'anchorId', 'textSnippet', 'anchorOffset', 'scrollRange']
    .every(key => a[key] === b[key]);
}

function nativePdfViewer(view) {
  const child = view?.viewer?.child;
  return child?.pdfViewer?.pdfViewer ?? child?.pdfViewer ?? view?.pdfViewer?.pdfViewer ?? view?.pdfViewer ?? null;
}

function linkTitle(title) {
  return String(title || '').replace(/[\r\n]/g, ' ').replace(/[\\[\]]/g, '\\$&');
}

class PositionMemory {
  constructor(plugin) {
    this.plugin = plugin;
    this.navigations = new WeakMap();
  }

  markWebviewNavigation(webviewEl) {
    this.navigations.set(webviewEl, Date.now());
  }

  async captureWebviewState(webviewEl) {
    const navigationStartedAt = this.navigations.get(webviewEl);
    const empty = { scrollState: null, videoTime: 0, videoPlaying: false, videoPresent: false };
    try {
      const { readerError } = require('./reader-check');
      const state = await webviewEl.executeJavaScript(`(${readerError})() ? null : ${script(readPage)}`);
      if (navigationStartedAt !== this.navigations.get(webviewEl) || !state) return empty;
      return { ...state, navigationStartedAt: navigationStartedAt ?? state.navigationStartedAt };
    } catch {
      return empty;
    }
  }

  updateWebsiteProgress(websiteEntry, captured, currentUrl) {
    const live = parseUrl(currentUrl);
    if (!live || authUrl(live) || !captured || captured.restoring) return false;
    if (!require('./webview').studyUrl(currentUrl)) return false;
    if (live.hostname === 'www.oreilly.com' && parseUrl(websiteEntry.url)?.hostname === 'learning.oreilly.com') return false;
    if (captured.pageUrl && chapterKey(captured.pageUrl) !== chapterKey(currentUrl)) return false;
    if (!captured.scrollState && (captured.videoPresent === false || !validTime(captured.videoTime))) return false;

    const currentKey = chapterKey(currentUrl);
    const oldKey = websiteEntry.progressChapter || chapterKey(websiteEntry.resumeUrl || websiteEntry.url);
    const progressMap = websiteEntry.chapterProgress || {};
    const cached = oldKey === currentKey ? websiteEntry : progressMap[currentKey] || {};
    const next = {
      scrollState: cached.scrollState ?? null,
      maxScrollState: cached.maxScrollState ?? null,
      videoTime: cached.videoTime ?? 0,
    };
    const justNavigated = validTime(captured.navigationStartedAt)
      && Date.now() - captured.navigationStartedAt < 4000;
    const scroll = captured.scrollState;
    if (scroll && validTime(scroll.ratio) && validTime(scroll.scrollTop)) {
      const temporaryZero = justNavigated && !scroll.ratio && !scroll.scrollTop
        && (positiveNumber(next.scrollState?.scrollTop) || positiveNumber(next.scrollState?.ratio));
      if (!temporaryZero) {
        next.scrollState = { ...scroll };
        if (scroll.ratio > (next.maxScrollState?.ratio || 0)) next.maxScrollState = { ...scroll };
      }
    }
    if (captured.videoPresent !== false && validTime(captured.videoTime)
      && !(justNavigated && !captured.videoTime && next.videoTime > 0)) {
      next.videoTime = captured.videoTime;
    }
    const nextUrl = isYouTube(live) && (captured.videoPresent !== false || next.videoTime > 0)
      ? rewriteYouTubeTimestampUrl(currentUrl, next.videoTime) : currentUrl;
    const changed = oldKey !== currentKey || (websiteEntry.resumeUrl || websiteEntry.url) !== nextUrl
      || websiteEntry.videoTime !== next.videoTime
      || !(next.scrollState === websiteEntry.scrollState || samePosition(next.scrollState, websiteEntry.scrollState))
      || !(next.maxScrollState === websiteEntry.maxScrollState || samePosition(next.maxScrollState, websiteEntry.maxScrollState));
    if (!changed) return false;
    if (oldKey && oldKey !== currentKey) {
      progressMap[oldKey] = {
        scrollState: websiteEntry.scrollState ?? null,
        maxScrollState: websiteEntry.maxScrollState ?? null,
        videoTime: websiteEntry.videoTime ?? 0,
      };
    }
    progressMap[currentKey] = next;
    Object.assign(websiteEntry, next, { resumeUrl: nextUrl, progressChapter: currentKey, chapterProgress: progressMap });
    return true;
  }

  async restoreWebviewState(webviewEl, websiteEntry, { useFurthest = false } = {}) {
    const live = webviewEl.getURL?.() || websiteEntry.resumeUrl || websiteEntry.url;
    const parsed = parseUrl(live);
    if (!parsed || authUrl(parsed)) return;
    const key = chapterKey(live);
    const stored = (websiteEntry.progressChapter || chapterKey(websiteEntry.resumeUrl || websiteEntry.url)) === key
      ? websiteEntry : websiteEntry.chapterProgress?.[key] ?? {};
    const scroll = useFurthest ? stored.maxScrollState : stored.scrollState;
    const explicitTimestamp = new URLSearchParams(parsed.hash.slice(1)).has('shakthi-t') ? parseTimestampFromUrl(live) : null;
    const timestamp = explicitTimestamp ?? (positiveNumber(stored.videoTime) ? stored.videoTime : parseTimestampFromUrl(live));
    if (!scroll && (useFurthest || timestamp == null)) return;
    try {
      await webviewEl.executeJavaScript(script(restorePage, scroll, timestamp, live, useFurthest));
    } catch {}
  }

  async webReference(view) {
    const url = parseUrl(view.currentUrl());
    if (!view.ready || !url || authUrl(url) || url.username || url.password ||
        [...url.searchParams.keys()].some(key => /^(token|access_token|id_token|ticket|code|password|sessionid)$/i.test(key))) {
      throw new Error('Open a reading page before inserting a link.');
    }
    let state;
    try { state = await view.wv.executeJavaScript(script(readPage)); } catch {}
    if (view.closed || view.currentUrl() !== url.href || (state?.pageUrl && state.pageUrl !== url.href)) {
      throw new Error('The page changed. Insert the link again.');
    }
    let label = linkTitle(view.wv.getTitle() || url.hostname);
    const scroll = state?.scrollState;
    const hasVideoProgress = state?.videoPresent && validTime(state.videoTime) &&
      (state.videoTime >= 1 || state.videoPlaying || isYouTube(url));
    if (hasVideoProgress) {
      const seconds = Math.floor(state.videoTime);
      label += ' · ' + formatTimestamp(seconds);
      if (isYouTube(url)) url.searchParams.set('t', String(seconds));
      const route = url.hash.slice(1).split('&').filter(p => p && !p.startsWith('shakthi-t=')).join('&');
      url.hash = 'shakthi-t=' + seconds + (route ? '&' + route : '');
    } else if (scroll?.anchorId && !url.hash.startsWith('#/')) {
      url.hash = encodeURIComponent(scroll.anchorId);
    } else if (scroll?.textSnippet) {
      // Standard browser text fragments survive later changes to reading progress.
      const snippet = scroll.textSnippet.replace(/\s+\S*$/, '') || scroll.textSnippet;
      const text = encodeURIComponent(snippet).replace(/-/g, '%2D');
      url.hash = url.hash.split(':~:')[0] + ':~:text=' + text;
    }
    return '[' + label + '](<' + url.href + '>)';
  }

  async stampVideoToNote(webviewEl, pageUrl, pageTitle) {
    const editorView = this.leftEditor();
    const link = parseUrl(pageUrl);
    if (!editorView || !link) return null;
    const navigation = this.navigations.get(webviewEl);
    const frame = await webviewEl.executeJavaScript(script(readVideoFrame));
    if (navigation !== this.navigations.get(webviewEl)) return null;
    if (!frame || frame.protected || !validTime(frame.time) || (frame.url && chapterKey(frame.url) !== chapterKey(pageUrl))) return null;
    let binary = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(frame.png || '')?.[1];
    binary = binary ? Buffer.from(binary, 'base64') : (frame.rect ? (await webviewEl.capturePage?.(frame.rect))?.toPNG() : null);
    if (!binary?.length || navigation !== this.navigations.get(webviewEl)) return null;
    const seconds = Math.floor(frame.time);
    link.hash = 'shakthi-t=' + seconds;
    const path = await this.writeVideoImage(editorView.file, binary);
    const label = '⏱ ' + formatTimestamp(seconds) + ' - ' + linkTitle(pageTitle || link.hostname);
    const markdown = '![[' + path + '|450]]\n[' + label + '](<' + link.href + '>)';
    editorView.editor.replaceSelection(markdown);
    return markdown;
  }

  async writeVideoImage(note, bytes) {
    const { vault } = this.plugin.app;
    const filename = 'shakthi-video-' + randomUUID() + '.png';
    let path;
    if (vault.getAvailablePathForAttachment) {
      path = await vault.getAvailablePathForAttachment(filename, note.path);
    } else {
      path = 'images/' + filename;
    }
    const segments = path.split('/').slice(0, -1);
    let folder = '';
    for (const segment of segments) {
      folder = folder ? folder + '/' + segment : segment;
      if (await vault.adapter.exists(folder)) continue;
      try { await vault.createFolder(folder); }
      catch (error) { if (!(await vault.adapter.exists(folder))) throw error; }
    }
    await vault.createBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    return path;
  }

  leftEditor() {
    const view = this.plugin.layout?.getActiveLeftMarkdownLeaf?.()?.view;
    return view?.file && view.editor?.replaceSelection && view.file.path.endsWith('.md') ? view : null;
  }

  capturePdfLeafState(leaf) {
    const view = leaf?.view;
    const file = view?.file?.path || leaf?.getViewState?.()?.state?.file;
    if (typeof file !== 'string' || !/\.pdf$/i.test(file)) return null;
    const state = leaf?.getViewState?.()?.state ?? {};
    const viewer = nativePdfViewer(view);
    const lumenPage = Number(view?.containerEl?.querySelector?.('.lumen-page-input')?.value);
    const page = [lumenPage, viewer?.currentPageNumber, state.page, Number(/(?:^|#)page=(\d+)/.exec(state.subpath || '')?.[1])]
      .find(positiveNumber) || 1;
    const zoom = [view?.currentZoom?.(), viewer?.currentScale, state.zoom].find(positiveNumber) || 1;
    return { file, page: Math.floor(page), zoom };
  }

  async openPdfAtSavedPage(leaf, filePath, savedPdfState) {
    const { vault } = this.plugin.app;
    const file = vault.getFileByPath?.(filePath) ?? vault.getAbstractFileByPath?.(filePath);
    if (!file || !/\.pdf$/i.test(filePath)) return;
    const page = positiveNumber(savedPdfState?.page) ? Math.max(1, Math.floor(savedPdfState.page)) : null;
    const zoom = positiveNumber(savedPdfState?.zoom) ? savedPdfState.zoom : null;
    const subpath = typeof savedPdfState?.subpath === 'string' && savedPdfState.subpath
      ? (savedPdfState.subpath.startsWith('#') ? savedPdfState.subpath : '#' + savedPdfState.subpath)
      : (page ? '#page=' + page : null);
    const lumen = this.plugin.app.plugins?.getPlugin?.('lumen-pdf-annotator')
      ?? this.plugin.app.plugins?.plugins?.['lumen-pdf-annotator'];
    const position = page ? { page, updatedAt: Date.now() } : null;
    if (lumen && page) {
      const lumenZoom = lumen.viewState?.data?.pdfs?.[filePath]?.zoom
        ?? lumen.settings?.pdfViewState?.pdfs?.[filePath]?.zoom;
      this.seedLumenCache(lumen, filePath, { ...position, zoom: zoom ?? lumenZoom ?? 1.25 });
    }
    let hash;
    let seeded = false;
    if (lumen && position && lumen.viewState?.positionStore && vault.readBinary) {
      const bytes = await vault.readBinary(file);
      hash = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
      seeded = await this.syncLumenPosition(lumen, hash, position);
    }

    await leaf.openFile(file, subpath ? { eState: { subpath }, active: true } : { active: true });
    if (!page && !zoom) return;
    if (leaf.view?.restorePage) {
      const view = leaf.view;
      if (hash && !seeded) await this.syncLumenPosition(lumen, hash, position);
      if (zoom && leaf.view === view) await view.restoreZoom?.(zoom, false);
      if (page && leaf.view === view && view.file?.path === filePath) view.restorePage(page);
      return;
    }
    this.restoreNativePdf(leaf, filePath, page, zoom).catch(error => console.error('[Shakthi] PDF restore failed', error));
  }

  seedLumenCache(lumen, filePath, entry) {
    if (lumen.settings) {
      const cache = lumen.settings.pdfViewState ??= { version: 1, pdfs: {} };
      (cache.pdfs ??= {})[filePath] = entry;
    }
    const viewState = lumen.viewState;
    viewState?.legacyPositions?.set(filePath, { page: entry.page, updatedAt: entry.updatedAt });
    if (viewState?.data?.pdfs) viewState.data.pdfs[filePath] = { zoom: entry.zoom, mobileFit: false };
    try {
      const storage = viewState?.localStorage ?? globalThis.localStorage;
      if (!storage) return;
      const vaultName = this.plugin.app.vault.getName?.() ?? 'default';
      const key = viewState?.localStateKey || 'lumen-pdf-annotator:pdf-view-state:v1:' + encodeURIComponent(vaultName);
      let previous;
      try { previous = JSON.parse(storage.getItem(key)); } catch {}
      storage.setItem(key, JSON.stringify({
        version: 1,
        pdfs: { ...previous?.pdfs, ...viewState?.data?.pdfs, [filePath]: entry },
      }));
    } catch {}
  }

  async syncLumenPosition(lumen, hash, position) {
    const viewState = lumen.viewState;
    const { positionStore } = viewState;
    try {
      const prior = await positionStore.read(hash);
      position.updatedAt = Math.max(position.updatedAt, (prior?.updatedAt || 0) + 1);
      const saved = await positionStore.save(hash, position);
      viewState.positions?.set(hash, saved);
      const pending = viewState.pendingPositions?.get(hash);
      if (pending && pending.updatedAt <= saved.updatedAt) viewState.pendingPositions.delete(hash);
      return true;
    } catch {
      // Lumen creates the content directory on first open.
      return false;
    }
  }

  async restoreNativePdf(leaf, filePath, page, zoom) {
    const view = leaf.view;
    for (let attempt = 0; attempt < 12; attempt++) {
      if (this.plugin.unloading || leaf.view !== view || (view?.file?.path && view.file.path !== filePath)) return;
      const viewer = nativePdfViewer(view);
      if (viewer && viewer.pagesCount !== 0) {
        if (zoom) viewer.currentScale = zoom;
        if (page) viewer.currentPageNumber = Math.min(page, viewer.pagesCount || page);
        return;
      }
      if (!view?.viewer && view?.getViewType?.() !== 'pdf') return;
      await delay(150);
    }
  }

  async stampPdfPageToNote(leafOrFilePath, pageOverride) {
    const editorView = this.leftEditor();
    if (!editorView) return null;
    let state;
    if (typeof leafOrFilePath === 'string') {
      const classroom = this.plugin.store?.getClassroom(this.plugin.store.data.activeClassroomId);
      state = { file: leafOrFilePath, page: classroom?.pdfStates?.[leafOrFilePath]?.page || 1 };
    } else {
      state = this.capturePdfLeafState(leafOrFilePath);
    }
    if (!state || !/\.pdf$/i.test(state.file)) return null;
    const page = Math.floor(positiveNumber(pageOverride) ? pageOverride : state.page);
    const title = state.file.split('/').pop().replace(/\.pdf$/i, '').replace(/[|\[\]\r\n]/g, ' ');
    const markdown = '[[' + state.file + '#page=' + page + '|📄 ' + title + ' - Page ' + page + ']]';
    editorView.editor.replaceSelection(markdown);
    return markdown;
  }
}

module.exports = { PositionMemory, formatTimestamp, parseTimestampFromUrl, rewriteYouTubeTimestampUrl };
