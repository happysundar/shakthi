const { setIcon } = require('obsidian');

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const OAUTH_HOSTS = [
  /(^|\.)accounts\.google\.com$/i,
  /(^|\.)appleid\.apple\.com$/i,
  /(^|\.)login\.microsoftonline\.com$/i,
  /(^|\.)login\.live\.com$/i,
  /(^|\.)auth0\.com$/i,
  /(^|\.)okta\.com$/i,
  /(^|\.)onelogin\.com$/i,
  /(^|\.)cognito\.amazonaws\.com$/i,
];
const OAUTH_PATHS = /\/(oauth2?|authorize|openid|sso|saml|login\/oauth|signin|federation)\b/i;

function nextZoomFactor(current, direction) {
  const value = Number.isFinite(current) ? current : 1;
  if (direction === 0) return 1;
  if (direction > 0) return ZOOM_STEPS.find(step => step > value + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < value - 0.001) return ZOOM_STEPS[i];
  }
  return ZOOM_STEPS[0];
}

function isOAuthPopupUrl(url, features = '') {
  if (typeof url !== 'string' || !url) return false;
  if (url === 'about:blank') return true;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  if (OAUTH_HOSTS.some(pattern => pattern.test(parsed.hostname))) return true;
  if (OAUTH_PATHS.test(parsed.pathname)) return true;
  if (/(?:^|,)\s*(?:width|height)\s*=\s*\d+/i.test(String(features || ''))) return true;
  return false;
}

function themeCss(mode, alreadyDark = false) {
  if (mode === 'light') return ':root { color-scheme: light !important; } html { filter: none !important; }';
  if (mode !== 'dark') return '';
  if (alreadyDark) return ':root { color-scheme: dark !important; }';
  return `:root { color-scheme: dark !important; }
html { filter: invert(0.92) hue-rotate(180deg) !important; background: #fff !important; }
img, video, picture, canvas, iframe { filter: invert(1) hue-rotate(180deg) !important; }`;
}

// Executed inside the guest to avoid double-inverting sites that are already dark.
function isGuestPageDark() {
  const rgb = value => {
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(value || '');
    if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
    return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255;
  };
  for (const el of [document.body, document.documentElement]) {
    const lum = rgb(el && getComputedStyle(el).backgroundColor);
    if (lum !== null) return lum < 0.35;
  }
  return false;
}

function getElectronRemote() {
  try { return require('@electron/remote'); } catch { return null; }
}

function attachBrowserExtras(view, root, wv, remote = getElectronRemote()) {
  const bar = root.createDiv({ cls: 'shakthi-find-bar' });
  bar.hidden = true;
  const input = bar.createEl('input', {
    cls: 'shakthi-find-input',
    attr: { type: 'search', placeholder: 'Find in page', 'aria-label': 'Find in page' },
  });
  const count = bar.createSpan({ cls: 'shakthi-find-count', attr: { 'aria-live': 'polite' } });
  const iconBtn = (label, icon, onClick) => {
    const btn = bar.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': label, title: label } });
    setIcon(btn, icon);
    btn.addEventListener('click', onClick);
    return btn;
  };
  const prevBtn = iconBtn('Previous match', 'chevron-up', () => find(false, true));
  const nextBtn = iconBtn('Next match', 'chevron-down', () => find(true, true));
  iconBtn('Close find bar', 'x', () => closeFind());

  let lastQuery = '';
  let zoomFactor = 1;
  let themeMode = 'auto';
  let themeCssKey = null;
  let wc = null;
  const popups = new Set();

  function find(forward = true, findNext = false) {
    const query = input.value;
    if (!query) {
      lastQuery = '';
      count.textContent = '';
      wv.stopFindInPage?.('clearSelection');
      return;
    }
    const next = findNext && query === lastQuery;
    lastQuery = query;
    wv.findInPage?.(query, { forward, findNext: next });
  }

  function openFind() {
    bar.hidden = false;
    input.focus();
    input.select();
    if (input.value) find(true, false);
  }

  function closeFind() {
    if (bar.hidden) return;
    bar.hidden = true;
    lastQuery = '';
    count.textContent = '';
    wv.stopFindInPage?.('clearSelection');
    wv.focus?.();
  }

  input.addEventListener('input', () => find(true, false));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      find(!event.shiftKey, true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeFind();
    }
  });

  const onFound = event => {
    const res = event.result;
    if (!res || !input.value) {
      count.textContent = '';
      return;
    }
    count.textContent = `${res.activeMatchOrdinal || 0} / ${res.matches || 0}`;
    prevBtn.disabled = nextBtn.disabled = !res.matches;
  };
  wv.addEventListener('found-in-page', onFound);

  function setZoom(factor) {
    zoomFactor = Math.max(ZOOM_STEPS[0], Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], factor));
    try { wv.setZoomFactor?.(zoomFactor); } catch { /* Guest not ready yet. */ }
    return zoomFactor;
  }

  async function applyTheme(mode = themeMode) {
    themeMode = ['auto', 'light', 'dark'].includes(mode) ? mode : 'auto';
    if (themeCssKey && wv.removeInsertedCSS) {
      const old = themeCssKey;
      themeCssKey = null;
      await wv.removeInsertedCSS(old).catch(() => {});
    }
    if (themeMode === 'auto' || !wv.insertCSS) return;
    let alreadyDark = false;
    if (themeMode === 'dark' && wv.executeJavaScript) {
      try { alreadyDark = Boolean(await wv.executeJavaScript(`(${isGuestPageDark})()`)); }
      catch { alreadyDark = false; }
    }
    const css = themeCss(themeMode, alreadyDark);
    if (css) themeCssKey = await wv.insertCSS(css).catch(() => null);
  }

  function handleShortcut(key, mod, shift) {
    if (key === 'Escape' && !bar.hidden) { closeFind(); return true; }
    if (mod && shift && key === ' ') { view.plugin?.layout?.toggleStudyFocus?.(); return true; }
    if (!mod || shift) return false;
    const lower = String(key || '').toLowerCase();
    if (lower === 'f') { openFind(); return true; }
    if (lower === '=' || lower === '+') { setZoom(nextZoomFactor(zoomFactor, 1)); return true; }
    if (lower === '-') { setZoom(nextZoomFactor(zoomFactor, -1)); return true; }
    if (lower === '0') { setZoom(1); return true; }
    return false;
  }

  const onHostKey = event => {
    if (handleShortcut(event.key, event.metaKey || event.ctrlKey, event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  root.addEventListener('keydown', onHostKey, true);

  const onBeforeInput = (event, inputEvent) => {
    if (inputEvent?.type !== 'keyDown') return;
    const mod = Boolean(inputEvent.meta || inputEvent.control);
    if (handleShortcut(inputEvent.key, mod, Boolean(inputEvent.shift))) {
      event.preventDefault?.();
    }
  };

  const onCreateWindow = child => {
    if (!child) return;
    popups.add(child);
    child.once?.('closed', () => popups.delete(child));
  };

  function bindWebContents() {
    if (!remote?.webContents || typeof wv.getWebContentsId !== 'function') return;
    let nextWc;
    try { nextWc = remote.webContents.fromId(wv.getWebContentsId()); } catch { return; }
    if (!nextWc || nextWc === wc) return;
    unbindWebContents();
    wc = nextWc;
    wc.on?.('before-input-event', onBeforeInput);
    wc.on?.('did-create-window', onCreateWindow);
    wc.setWindowOpenHandler?.(({ url, features }) => {
      if (isOAuthPopupUrl(url, features)) {
        const parent = remote.getCurrentWindow?.();
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            ...(parent ? { parent } : {}),
            autoHideMenuBar: true,
            webPreferences: {
              partition: 'persist:shakthi-learning',
              contextIsolation: true,
              sandbox: true,
              nodeIntegration: false,
            },
          },
        };
      }
      if (/^https?:/i.test(url)) view.navigate?.(url);
      return { action: 'deny' };
    });
  }

  function unbindWebContents() {
    if (!wc) return;
    try {
      wc.removeListener?.('before-input-event', onBeforeInput);
      wc.removeListener?.('did-create-window', onCreateWindow);
    } catch { /* Already destroyed. */ }
    wc = null;
  }

  const onDomReady = () => {
    bindWebContents();
    if (zoomFactor !== 1) setZoom(zoomFactor);
    themeCssKey = null;
    if (themeMode !== 'auto') void applyTheme(themeMode);
  };
  wv.addEventListener('dom-ready', onDomReady);

  return {
    bar,
    openFind,
    closeFind,
    getZoom: () => zoomFactor,
    zoomIn: () => setZoom(nextZoomFactor(zoomFactor, 1)),
    zoomOut: () => setZoom(nextZoomFactor(zoomFactor, -1)),
    resetZoom: () => setZoom(1),
    getTheme: () => themeMode,
    setTheme: mode => applyTheme(mode),
    dispose() {
      unbindWebContents();
      for (const child of popups) {
        try { if (!child.isDestroyed?.()) child.close?.(); } catch { /* Ignore closed popup. */ }
      }
      popups.clear();
      root.removeEventListener('keydown', onHostKey, true);
      wv.removeEventListener('found-in-page', onFound);
      wv.removeEventListener('dom-ready', onDomReady);
      bar.remove();
    },
  };
}

module.exports = {
  ZOOM_STEPS,
  nextZoomFactor,
  isOAuthPopupUrl,
  themeCss,
  isGuestPageDark,
  attachBrowserExtras,
};
