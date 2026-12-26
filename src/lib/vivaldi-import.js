const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {
  YOUTUBE_MARKERS,
  getVivaldiUserAgent,
  stripLeadingDot,
  isValidHostname,
  hostMatches,
  isYoutubeAllowlistCookie,
  listVivaldiProfiles,
  listProfileDomains,
  readVivaldiCookies,
} = require('./vivaldi-cookies');

const SHAKTHI_PARTITION = 'persist:shakthi-learning';

function getRemoteSession() {
  try { return require('@electron/remote')?.session ?? null; }
  catch { return null; }
}

function applyVivaldiUserAgent(sessionApi = getRemoteSession(), deps = {}) {
  const ua = getVivaldiUserAgent(deps);
  if (!ua) return null;
  try {
    const ses = sessionApi?.fromPartition?.(SHAKTHI_PARTITION);
    ses?.setUserAgent?.(ua);
  } catch {}
  return ua;
}

function isYoutubePlaybackUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!/^https?:$/.test(url.protocol)) return false;
    return hostMatches(url.hostname, 'youtube.com') || hostMatches(url.hostname, 'youtu.be');
  } catch {
    return false;
  }
}

function toElectronCookie(cookie, nowSec = Date.now() / 1000) {
  if (!cookie?.name || typeof cookie.value !== 'string' || !cookie.value.length || !cookie.domain) {
    return null;
  }
  const host = stripLeadingDot(cookie.domain);
  if (!host) return null;
  const isHostPrefix = cookie.name.startsWith('__Host-');
  const isSecurePrefix = cookie.name.startsWith('__Secure-');
  const secure = isHostPrefix || isSecurePrefix ? true : Boolean(cookie.secure);
  const cookiePath = isHostPrefix ? '/' : (cookie.path || '/');
  const entry = {
    url: `${secure ? 'https' : 'http'}://${host}${cookiePath}`,
    name: cookie.name,
    value: cookie.value,
    path: cookiePath,
    secure,
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (!isHostPrefix) entry.domain = cookie.domain;
  if (cookie.sameSite && cookie.sameSite !== 'unspecified') entry.sameSite = cookie.sameSite;
  if (Number.isFinite(cookie.expirationDate)) {
    if (cookie.expirationDate <= nowSec) return null;
    entry.expirationDate = cookie.expirationDate;
  }
  return entry;
}

async function getYoutubeSessionCookies(sessionApi = getRemoteSession(), nowSec = Date.now() / 1000) {
  const ses = sessionApi?.fromPartition?.(SHAKTHI_PARTITION);
  if (!ses?.cookies?.get) return [];
  const found = new Map();
  for (const domain of ['youtube.com', 'google.com']) {
    let list = [];
    try { list = await ses.cookies.get({ domain }); } catch { continue; }
    for (const c of list || []) {
      if (!c?.name || typeof c.value !== 'string' || !c.value.length || !c.domain) continue;
      if (!isYoutubeAllowlistCookie(c.domain, c.name)) continue;
      if (Number.isFinite(c.expirationDate) && c.expirationDate <= nowSec) continue;
      const key = `${c.domain}\t${c.path || '/'}\t${c.name}`;
      const prev = found.get(key);
      if (!prev || (c.expirationDate || 0) > (prev.expirationDate || 0)) {
        found.set(key, c);
      }
    }
  }
  return [...found.values()];
}

async function hasYoutubeAuthCookies(sessionApi = getRemoteSession(), nowSec = Date.now() / 1000) {
  const cookies = await getYoutubeSessionCookies(sessionApi, nowSec);
  return cookies.some(c => YOUTUBE_MARKERS.has(c.name));
}

async function shouldShowYoutubeSignedOutRow(url, { dismissed = false, sessionApi = getRemoteSession(), nowSec = Date.now() / 1000 } = {}) {
  if (dismissed || !isYoutubePlaybackUrl(url)) return false;
  return !(await hasYoutubeAuthCookies(sessionApi, nowSec));
}

function formatNetscapeCookies(cookies, nowSec = Date.now() / 1000) {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const c of cookies || []) {
    if (!c?.name || typeof c.value !== 'string' || !c.value.length || !c.domain) continue;
    if (!isYoutubeAllowlistCookie(c.domain, c.name)) continue;
    if (Number.isFinite(c.expirationDate) && c.expirationDate <= nowSec) continue;
    const cookiePath = c.path || '/';
    if (/[\r\n\t]/.test(c.domain) || /[\r\n\t]/.test(cookiePath) || /[\r\n\t]/.test(c.name) || /[\r\n\t]/.test(c.value)) {
      continue;
    }
    const domainField = (c.httpOnly ? '#HttpOnly_' : '') + c.domain;
    const includeSubdomains = c.domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expiry = Number.isFinite(c.expirationDate) ? String(Math.floor(c.expirationDate)) : '0';
    lines.push([domainField, includeSubdomains, cookiePath, secure, expiry, c.name, c.value].join('\t'));
  }
  return lines.join('\n') + '\n';
}

async function withYoutubeCookies(fn, deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') return fn({});
  const sessionApi = deps.sessionApi !== undefined ? deps.sessionApi : getRemoteSession();
  const nowSec = deps.nowSec ?? (Date.now() / 1000);
  const cookies = await getYoutubeSessionCookies(sessionApi, nowSec);
  if (!cookies.some(c => YOUTUBE_MARKERS.has(c.name))) return fn({});

  const userAgent = deps.userAgent !== undefined ? deps.userAgent : getVivaldiUserAgent(deps);
  const fsApi = deps.fs || fsp;
  const tmpDir = deps.tmpDir || os.tmpdir();
  const cookiesFile = path.join(tmpDir, 'shakthi-yt-cookies-' + crypto.randomUUID() + '.txt');
  const content = formatNetscapeCookies(cookies, nowSec);
  await fsApi.writeFile(cookiesFile, content, { encoding: 'utf8', mode: 0o600 });
  try { await fsApi.chmod(cookiesFile, 0o600); } catch {}
  try {
    return await fn({ cookiesFile, userAgent });
  } finally {
    await fsApi.unlink(cookiesFile).catch(() => {});
  }
}

async function importVivaldiCookies({ cookiesPath, youtube = true, domains = [] } = {}, deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') throw Error('Vivaldi cookie import is available on macOS.');
  const extraDomains = Array.isArray(domains) ? domains.map(stripLeadingDot).filter(Boolean) : [];
  if (!youtube && !extraDomains.length) {
    return { set: 0, skipped: 0, sessionOnlyYoutube: false, emptySelection: true };
  }

  const sessionApi = deps.sessionApi !== undefined ? deps.sessionApi : getRemoteSession();
  const ses = sessionApi?.fromPartition?.(SHAKTHI_PARTITION);
  if (!ses?.cookies?.set) throw Error('Shakti browser session is not available.');

  const nowSec = deps.nowSec ?? (Date.now() / 1000);
  const { cookies, skipped: readSkipped } = await readVivaldiCookies(
    cookiesPath,
    { youtube, domains: extraDomains },
    { ...deps, nowSec },
  );

  let set = 0;
  let skipped = readSkipped;
  let youtubeSet = 0;
  let youtubePersistent = 0;

  for (const cookie of cookies) {
    const spec = toElectronCookie(cookie, nowSec);
    if (!spec) {
      skipped++;
      continue;
    }
    try {
      await ses.cookies.set(spec);
      set++;
      if (cookie.youtubeAllowlist) {
        youtubeSet++;
        if (Number.isFinite(spec.expirationDate)) youtubePersistent++;
      }
    } catch {
      skipped++;
    }
  }

  if (set > 0 && deps.views) {
    for (const view of deps.views) {
      const url = view?.currentUrl?.();
      if (url && isYoutubePlaybackUrl(url)) {
        try { view.wv?.reload?.(); } catch {}
      }
    }
  }

  return {
    set,
    skipped,
    sessionOnlyYoutube: Boolean(youtube && youtubeSet > 0 && youtubePersistent === 0),
    emptySelection: false,
  };
}

function formatImportNotice(result) {
  if (result.emptySelection) return 'Select YouTube login or at least one domain.';
  const noun = result.set === 1 ? 'cookie' : 'cookies';
  const skipped = result.skipped ? ` (${result.skipped} skipped)` : '';
  const suffix = result.sessionOnlyYoutube ? ' The login lasts until Obsidian quits.' : '';
  return `Imported ${result.set} ${noun} from Vivaldi${skipped}.${suffix}`;
}

async function openVivaldiImportDialog(plugin, manager, deps = {}) {
  const { Modal, Notice } = require('obsidian');
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') {
    new Notice('Vivaldi cookie import is available on macOS.');
    return;
  }

  let profiles;
  try {
    profiles = await listVivaldiProfiles(deps);
  } catch (error) {
    new Notice(error.message);
    return;
  }

  const modal = new Modal(plugin.app);
  modal.modalEl?.classList?.add('sh-vivaldi-modal');
  modal.setTitle('Import Vivaldi cookies');

  const headerProfile = modal.titleEl?.createSpan?.({ cls: 'sh-vivaldi-profile' });
  const root = modal.contentEl;
  root.empty();
  root.classList.add('sh-vivaldi-dialog');

  let selectedProfile = profiles.length === 1 ? profiles[0] : null;
  let profileDomains = [];
  let youtube = true;
  const extra = new Set();
  let query = '';
  let busy = false;
  let closed = false;
  modal.onClose = () => { closed = true; };

  let profileSelect = null;
  if (profiles.length === 1) {
    if (headerProfile) headerProfile.textContent = profiles[0].name;
  } else {
    const pickerRow = root.createDiv({ cls: 'sh-vivaldi-picker' });
    pickerRow.createEl('label', { text: 'Vivaldi profile', attr: { for: 'sh-vivaldi-profile-select' } });
    profileSelect = pickerRow.createEl('select', { attr: { id: 'sh-vivaldi-profile-select' } });
    profileSelect.createEl('option', { text: 'Choose a profile', attr: { value: '' } });
    for (const p of profiles) {
      profileSelect.createEl('option', { text: p.name, attr: { value: p.dir } });
    }
  }

  const body = root.createDiv({ cls: 'sh-vivaldi-body' });

  const ytLabel = body.createEl('label', { cls: 'sh-vivaldi-check' });
  const ytBox = ytLabel.createEl('input', { attr: { type: 'checkbox' } });
  ytBox.checked = true;
  const ytText = ytLabel.createSpan();
  ytText.createEl('strong', { text: 'YouTube login' });
  ytText.createSpan({
    cls: 'sh-vivaldi-desc',
    text: 'Copies the Google and YouTube sign-in cookies used to play and download this lecture.',
  });
  ytBox.addEventListener('change', () => { youtube = ytBox.checked; });

  const search = body.createEl('input', {
    cls: 'sh-vivaldi-search',
    attr: { type: 'search', placeholder: 'Search or add a domain', 'aria-label': 'Search or add a domain' },
  });

  const listEl = body.createEl('ul', { cls: 'sh-vivaldi-domains' });
  const warnEl = body.createEl('p', {
    cls: 'sh-vivaldi-warn',
    text: 'An added domain copies every cookie for that host. YouTube login stays on the sign-in cookies only.',
  });
  warnEl.hidden = true;

  const statusEl = body.createDiv({ cls: 'sh-vivaldi-status', attr: { role: 'status' } });

  const foot = root.createDiv({ cls: 'sh-vivaldi-foot' });
  const cancelBtn = foot.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
  cancelBtn.addEventListener('click', () => modal.close());
  const importBtn = foot.createEl('button', { cls: 'mod-cta', text: 'Import', attr: { type: 'button' } });

  function updateButtons() {
    importBtn.disabled = busy || !selectedProfile;
    warnEl.hidden = extra.size === 0;
  }

  function renderDomains() {
    listEl.empty();
    const q = stripLeadingDot(query);
    const known = new Set([...profileDomains, ...extra]);
    const sorted = [...known].sort();
    const visible = q ? sorted.filter(d => d.includes(q)) : sorted;

    for (const domain of visible) {
      const li = listEl.createEl('li');
      const label = li.createEl('label');
      const box = label.createEl('input', { attr: { type: 'checkbox' } });
      box.checked = extra.has(domain);
      label.append(domain);
      box.addEventListener('change', () => {
        if (box.checked) extra.add(domain);
        else extra.delete(domain);
        updateButtons();
      });
    }

    if (q && isValidHostname(q) && !known.has(q)) {
      const li = listEl.createEl('li');
      const label = li.createEl('label');
      const box = label.createEl('input', { attr: { type: 'checkbox' } });
      label.append('Add ' + q);
      box.addEventListener('change', () => {
        if (box.checked) {
          extra.add(q);
          query = '';
          search.value = '';
          renderDomains();
          updateButtons();
        }
      });
    }
  }

  async function loadDomainsFor(profile) {
    profileDomains = [];
    statusEl.textContent = '';
    renderDomains();
    if (!profile) return;
    try {
      const hosts = await listProfileDomains(profile.cookiesPath, deps);
      if (closed || selectedProfile !== profile) return;
      profileDomains = hosts;
      renderDomains();
    } catch (error) {
      if (!closed) statusEl.textContent = error.message;
    }
  }

  if (profileSelect) {
    profileSelect.addEventListener('change', () => {
      selectedProfile = profiles.find(p => p.dir === profileSelect.value) || null;
      if (headerProfile) headerProfile.textContent = selectedProfile?.name || '';
      updateButtons();
      void loadDomainsFor(selectedProfile);
    });
  }

  search.addEventListener('input', () => {
    query = search.value;
    renderDomains();
  });

  importBtn.addEventListener('click', async () => {
    if (busy || !selectedProfile) return;
    if (!youtube && extra.size === 0) {
      statusEl.textContent = 'Select YouTube login or at least one domain.';
      return;
    }
    busy = true;
    statusEl.textContent = '';
    updateButtons();
    try {
      const result = await importVivaldiCookies(
        { cookiesPath: selectedProfile.cookiesPath, youtube, domains: [...extra] },
        { ...deps, views: manager?.views },
      );
      if (result.set > 0 && manager) {
        manager.hideYoutubeSignedOutRows?.();
      }
      modal.close();
      new Notice(formatImportNotice(result));
    } catch (error) {
      if (!closed) statusEl.textContent = error.message;
      busy = false;
      updateButtons();
    }
  });

  updateButtons();
  modal.open();
  if (selectedProfile) void loadDomainsFor(selectedProfile);
}

module.exports = {
  SHAKTHI_PARTITION,
  getRemoteSession,
  applyVivaldiUserAgent,
  isYoutubePlaybackUrl,
  toElectronCookie,
  getYoutubeSessionCookies,
  hasYoutubeAuthCookies,
  shouldShowYoutubeSignedOutRow,
  formatNetscapeCookies,
  withYoutubeCookies,
  importVivaldiCookies,
  formatImportNotice,
  openVivaldiImportDialog,
};
