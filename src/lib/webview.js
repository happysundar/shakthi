const { Menu, setIcon, ItemView, Notice, SecretComponent } = require('obsidian');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { handleLectureLogin } = require('./lecture-login');
const { pauseOnLoad, clearLectureAutoplayGuard } = require('./youtube-playback');
const { configureReader } = require('./reader-check');
const { browserFor } = require('./browser');
const { NativeReader } = require('./native-reader');
const { installImageCopy } = require('./image-copy');
const { attachBrowserExtras } = require('./browser-extras');
const { sourceInfo } = require('./book-notes');
const { syncStoreAuthSessions } = require('./session-sync');
const {
  applyVivaldiUserAgent,
  shouldShowYoutubeSignedOutRow,
  openVivaldiImportDialog,
} = require('./vivaldi-import');

const VIEW_TYPE_SHAKTHI_WEB = 'shakthi-web-view';
const LOGIN_COOLDOWN = 45_000;
const TEACH_FIELDS = [
  ['signInTrigger', 'Sign in link'],
  ['usernameInput', 'Username field'],
  ['nextButton', 'Continue button'],
  ['passwordInput', 'Password field'],
  ['submitButton', 'Submit button'],
];

function webUrl(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
  return null;
}

function inDomain(url, domain) {
  const host = webUrl(url)?.hostname;
  domain = String(domain || '').trim().toLowerCase().replace(/^\./, '');
  return Boolean(host && domain && (host === domain || host.endsWith('.' + domain)));
}

function bareManningLogin(value) {
  const url = webUrl(value);
  return url?.hostname === 'login.manning.com' && /^\/login\/?$/.test(url.pathname)
    && !url.searchParams.get('service');
}

function isAuthUrl(value) {
  const url = webUrl(value);
  return Boolean(url && (
    /^(?:sso|auth|login|accounts)\./i.test(url.hostname)
    || /\/(?:log[-_]?in|sign[-_]?in|signup|auth|oauth2?|sso|saml|authenticate|logout)(?:\/|$)/i.test(url.pathname)
    || (inDomain(url, 'coursera.org') && /^#authMode=/i.test(url.hash))
    || [...url.searchParams.keys()].some(key => /^(?:authmode|samlrequest|oauth_token)$/i.test(key))
  ));
}

function resourceKey(url) {
  const parts = url.pathname.split('/').filter(Boolean);
  if (inDomain(url, 'youtube.com') || url.hostname === 'youtu.be') {
    const video = url.searchParams.get('v')
      || (url.hostname === 'youtu.be' ? parts[0] : ['shorts', 'embed', 'live'].includes(parts[0]) && parts[1]);
    return video ? 'youtube:' + video : null;
  }
  const book = inDomain(url, 'oreilly.com') ? parts.indexOf('view') : -1;
  if (book !== -1 && parts[book + 2]) return 'oreilly:' + parts[book + 2];
  const course = inDomain(url, 'coursera.org') ? parts.findIndex(part => part === 'learn' || part === 'lecture') : -1;
  if (course !== -1 && parts[course + 1]) return 'coursera:' + parts[course + 1];
  if (inDomain(url, 'manning.com')) {
    const bookRoot = parts[0] === 'book' || parts[0] === 'books' ? parts[1] : parts[0];
    if (bookRoot && !['home', 'dashboard'].includes(bookRoot)) return 'manning:' + bookRoot;
  }
  return null;
}

function pageKey(url) {
  const value = webUrl(url);
  if (!value) return '';
  if (resourceKey(value)?.startsWith('youtube:')) return resourceKey(value);
  return value.origin + value.pathname.replace(/\/$/, '') + value.search;
}

function isSameBookOrCourse(startUrl, candidateUrl) {
  const start = webUrl(startUrl);
  const candidate = webUrl(candidateUrl);
  if (!start || !candidate || isAuthUrl(start) || isAuthUrl(candidate) || start.protocol !== candidate.protocol) return false;
  if (inDomain(start, 'youtube.com') && start.pathname === '/playlist') {
    const list = start.searchParams.get('list');
    return Boolean(list && inDomain(candidate, 'youtube.com') &&
      ['/playlist', '/watch'].includes(candidate.pathname) && candidate.searchParams.get('list') === list);
  }
  const key = resourceKey(start);
  if (key) return key === resourceKey(candidate);
  if (start.origin !== candidate.origin) return false;
  const pathname = start.pathname.replace(/\/$/, '');
  return pathname === candidate.pathname.replace(/\/$/, '')
    || Boolean(pathname && pathname !== '/home' && candidate.pathname.startsWith(pathname + '/'));
}

function sameReaderResource(target, current) {
  const a = studyUrl(target);
  const b = studyUrl(current);
  if (!a || !b) return false;
  if (pageKey(a.href) === pageKey(b.href)) return true;
  const key = resourceKey(a);
  // A publisher's home page or a common domain isn't a book identifier.
  return Boolean(key && /^(manning|oreilly|coursera):/.test(key) && key === resourceKey(b));
}

function studyUrl(url) {
  const page = webUrl(url);
  if (!page || isAuthUrl(url) ||
      [...page.searchParams.keys()].some(key => /^(token|access_token|id_token|ticket|code|password|sessionid)$/i.test(key))) return null;
  return page;
}

async function savePage(plugin, url, title, classroom = plugin.getActiveClassroom(), source = 'native') {
  const page = studyUrl(url);
  if (!classroom || !page) {
    new Notice('Open a study page and choose a classroom first.');
    return;
  }
  if (classroom.websites.some(entry => isSameBookOrCourse(entry.startUrl || entry.url, url))) {
    new Notice(`Already in ${classroom.name}`);
    return;
  }
  if (plugin.unloading || plugin.store.getClassroom(classroom.id) !== classroom) throw new Error('Classroom changed. Try again.');
  const entry = {
    id: randomUUID(), url, startUrl: url, title: title || page.hostname,
    savedFrom: source, browser: browserFor({ url }, plugin.store.data) === source ? 'default' : source,
    scrollState: null, maxScrollState: null, videoTime: 0,
  };
  classroom.websites.push(entry);
  try {
    await plugin.store.save();
  } catch (error) {
    classroom.websites = classroom.websites.filter(item => item !== entry);
    plugin.explorer?.refresh(true);
    throw error;
  }
  plugin.logActivity?.(`Saved "${entry.title}" to classroom "${classroom.name}"`);
  plugin.explorer?.refresh(true);
  new Notice(`Added to ${classroom.name}`);
  return { entry, classroom };
}

function runOp(args) {
  return new Promise((resolve, reject) => {
    execFile('/opt/homebrew/bin/op', args, { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

class CredentialResolver {
  constructor(plugin, execOp = runOp) {
    this.plugin = plugin;
    this.execOp = execOp;
    this.cache = new Map();
    this.queue = Promise.resolve();
    this.generation = 0;
  }

  clear() {
    this.generation++;
    this.cache.clear();
  }

  async resolve(site, { retry = false } = {}) {
    const key = site.id || site.domain;
    const existing = this.cache.get(key);
    if (existing) {
      const value = await existing;
      if (value || !retry || this.cache.get(key) !== existing) return value;
    }
    const generation = this.generation;
    const work = this.queue.then(() => generation === this.generation ? this.read(site) : null);
    this.cache.set(key, work);
    this.queue = work.catch(() => {});
    void work.catch(() => {
      if (this.cache.get(key) === work) this.cache.delete(key);
    });
    return work;
  }

  async read(site) {
    if (site.use1Password) {
      try {
        this.plugin?.logActivity?.(`1Password CLI: checking login for ${site.domain}`);
        const raw = await this.execOp(['item', 'list', '--categories', 'Login', '--format', 'json']);
        const items = typeof raw === 'string' ? JSON.parse(raw) : raw;
        const exact = site.opItem?.trim();
        const explicit = exact ? items.filter(item => item.id === exact || item.title === exact) : [];
        const domainMatches = items.filter(item => item.urls?.some(url => inDomain(url.href || url, site.domain)));
        const candidates = explicit.length ? explicit : domainMatches;
        if (candidates.length === 1) {
          const rawItem = await this.execOp(['item', 'get', candidates[0].id, '--format', 'json']);
          const item = typeof rawItem === 'string' ? JSON.parse(rawItem) : rawItem;
          const username = item.fields?.find(field => field.purpose === 'USERNAME' || field.id === 'username')?.value
            || site.username || '';
          const password = item.fields?.find(field => field.purpose === 'PASSWORD' || field.id === 'password')?.value;
          if (password) {
            this.plugin?.logActivity?.(`1Password CLI: resolved credentials for ${site.domain}`);
            return { username, password };
          }
        } else if (candidates.length > 1) {
          this.plugin?.logActivity?.(`1Password CLI: ${candidates.length} items match ${site.domain} (set exact item in Teach Login)`);
        }
      } catch {
        this.plugin?.logActivity?.(`1Password CLI unavailable for ${site.domain}, checking Keychain`);
      }
    }
    let password;
    if (site.passwordSecret) {
      try {
        password = await this.plugin.app.secretStorage?.getSecret(site.passwordSecret);
        if (password) this.plugin?.logActivity?.(`Keychain: resolved secret for ${site.domain}`);
      } catch {}
    }
    password ||= site.syncedPassword;
    return password ? { username: site.username || '', password } : null;
  }
}

function guestLogin(options) {
  const { origin, expectedUrl, selectors, mode, credentials } = options;
  if (location.origin !== origin || location.href !== expectedUrl) return 'moved';
  const coursera = origin === 'https://www.coursera.org';
  const captcha = () => {
    const selector = 'iframe[src*="challenges.cloudflare.com"],iframe[src*="recaptcha"],iframe[src*="hcaptcha"]';
    if (!coursera) return Boolean(document.querySelector(selector));
    // Coursera preloads invisible frames on the password step. Stop for a visible challenge.
    return Array.from(document.querySelectorAll(selector)).some(frame =>
      !frame.checkVisibility || frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  };
  if (captcha()) return 'captcha';
  const visible = el => el && el.getClientRects().length && !el.disabled && !el.readOnly;
  const query = selector => {
    if (!selector) return null;
    try { return Array.from(document.querySelectorAll(selector)).find(visible); } catch { return null; }
  };
  if (mode === 'inspect') {
    // LiveBook keeps the header link visible behind the sign-in dialog.
    if (location.hostname === 'livebook.manning.com' &&
        query(selectors.passwordInput || 'input[type="password"]')) return 'password';
    const trigger = query(selectors.signInTrigger) || (location.hostname === 'livebook.manning.com'
      && Array.from(document.querySelectorAll('header a,header button,[role="banner"] a,[role="banner"] button'))
        .find(el => visible(el) && /^sign\s+in$/i.test(el.textContent.trim())));
    if (options.clickTrigger && trigger) {
      trigger.click();
      return 'triggered';
    }
    if (trigger) return 'trigger';
    if (query(selectors.passwordInput || 'input[type="password"]')) return 'password';
    if (query(selectors.usernameInput || 'input[autocomplete="username"],input[type="email"]')) return 'username';
    return 'none';
  }

  const setValue = (el, value) => {
    if (!(el instanceof HTMLInputElement)) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };

  function buttonFor(el, taught) {
    const form = el.form || el.closest('form');
    const button = query(taught) || Array.from(form?.querySelectorAll('button[type="submit"],input[type="submit"],button:not([type])') || []).find(visible);
    if (!visible(button)) return null;
    const action = button.getAttribute('formaction') || form?.getAttribute('action');
    const localForm = coursera && action === 'javascript:void(0)' && form?.closest('[role="dialog"]');
    if (action && !localForm && new URL(action, location.href).origin !== origin) return null;
    return button;
  }

  function submitPassword() {
    if (location.origin !== origin || captcha()) return 'captcha';
    const password = query(selectors.passwordInput || 'input[type="password"]');
    if (!password) return 'wait';
    if (password.value !== credentials.password && !setValue(password, credentials.password)) return 'none';
    const submit = buttonFor(password, selectors.submitButton);
    if (!submit) return 'wait';
    if (captcha()) return 'captcha';
    setTimeout(() => {
      if (!captcha() && location.origin === origin && location.href === expectedUrl && submit.isConnected) submit.click();
    }, 30);
    return 'submitted';
  }

  const username = query(selectors.usernameInput
    || 'input[autocomplete="username"],input[autocomplete="email"],input[type="email"],input[name="username"]');
  if (username && credentials.username && username.value !== credentials.username && !username.readOnly)
    setValue(username, credentials.username);
  const result = submitPassword();
  if (result !== 'wait') return result;
  const password = query(selectors.passwordInput || 'input[type="password"]');
  const next = !password && username && credentials.username && buttonFor(username, selectors.nextButton);
  if ((!next && !password) || captcha()) return captcha() ? 'captcha' : 'none';
  return new Promise(resolve => {
    const finish = result => {
      observer.disconnect();
      clearTimeout(timer);
      resolve(result);
    };
    const observer = new MutationObserver(() => {
      const nextResult = submitPassword();
      if (nextResult !== 'wait') finish(nextResult);
    });
    const timer = setTimeout(() => finish('continued'), 8000);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    if (next && coursera) {
      setTimeout(() => {
        if (location.href === expectedUrl && !captcha() && next.isConnected && !next.disabled) next.click();
      }, 100);
    } else if (next) next.click();
    const immediate = submitPassword();
    if (immediate !== 'wait') finish(immediate);
  });
}

function executeGuest(wv, fn, args) {
  return wv.executeJavaScript('(' + fn.toString() + ')(' + JSON.stringify(args) + ')');
}

class AutoLoginRunner {
  constructor(manager, now = Date.now) {
    this.manager = manager;
    this.now = now;
    this.locks = new Set();
    this.cooldowns = new Map();
  }

  async run(view, url, explicit = false) {
    const parsed = webUrl(url);
    const site = this.manager.plugin.store.getSiteLoginForUrl(url);
    if (parsed?.protocol !== 'https:' || !site || !inDomain(url, site.domain)) return false;
    if (bareManningLogin(url) || inDomain(url, 'youtube.com') || inDomain(url, 'youtu.be')) return false;
    const key = site.domain.toLowerCase();
    if (this.locks.has(key) || this.now() < (this.cooldowns.get(key) || 0)) return false;
    this.locks.add(key);
    const options = {
      origin: parsed.origin, expectedUrl: parsed.href,
      selectors: site.taughtSelectors || {}, mode: 'inspect',
    };
    try {
      const inspect = await executeGuest(view.wv, guestLogin, options);
      if (inspect === 'captcha') {
        this.cooldowns.set(key, this.now() + LOGIN_COOLDOWN);
        this.manager.plugin.logActivity?.(`CAPTCHA detected on ${site.domain}, auto-login paused`);
        return true;
      }
      if (view.currentUrl() !== url || view.closed || view.teaching) return false;
      if (inspect === 'none' || inspect === 'moved') return false;
      const authPage = isAuthUrl(url) || (site.loginUrl && pageKey(url) === pageKey(site.loginUrl));
      const form = inspect === 'username' || inspect === 'password';
      if (!authPage && inspect !== 'trigger' && !(explicit && form)
        && !(form && (view.pendingTargetUrl || parsed.hostname === 'www.coursera.org'))) return false;
      const generation = this.manager.credentials.generation;
      const credentials = await this.manager.credentials.resolve(site, { retry: explicit });
      if (!credentials || generation !== this.manager.credentials.generation
        || view.currentUrl() !== url || view.closed || view.teaching) return false;
      if (inspect === 'trigger' && !authPage) {
        if (!explicit && view.pendingTargetUrl === url) return false;
        view.pendingTargetUrl = url;
        this.manager.plugin.logActivity?.(`Clicking Sign in trigger on ${parsed.hostname}`);
        await executeGuest(view.wv, guestLogin, { ...options, clickTrigger: true });
        return true;
      }
      view.pendingTargetUrl ||= view.lastReadingUrl || null;
      if (inspect === 'password') this.cooldowns.set(key, this.now() + LOGIN_COOLDOWN);
      this.manager.plugin.logActivity?.(`Auto-filling login on ${parsed.hostname}`);
      const result = await executeGuest(view.wv, guestLogin, { ...options, mode: 'fill', credentials });
      if (result === 'submitted' || result === 'captcha') this.cooldowns.set(key, this.now() + LOGIN_COOLDOWN);
      else this.cooldowns.delete(key);
      if (result === 'submitted') {
        view.loginSubmitted = true;
        this.manager.plugin.logActivity?.(`Submitted login for ${site.domain}`);
      }
      return result !== 'none' && result !== 'moved';
    } finally {
      this.locks.delete(key);
    }
  }
}

function guestActivity() {
  const name = '__shakthiActivity';
  if (!window[name]) {
    const activity = { last: 0 };
    const record = event => { if (event.isTrusted) activity.last = Date.now(); };
    for (const type of ['pointerdown', 'wheel', 'keydown']) {
      window.addEventListener(type, record, { capture: true, passive: true });
    }
    window[name] = activity;
  }
  return window[name].last;
}

async function pollActivity(reader) {
  const last = await executeGuest(reader.wv, guestActivity, null);
  if (!reader.closed && Number.isFinite(last) && last > (reader.lastActivity || 0) && Math.abs(Date.now() - last) < 5000) {
    reader.lastActivity = last;
    reader.plugin.tracker?.recordActivity();
  }
}

function teachClick(options) {
  if (location.origin !== options.origin) return null;
  return new Promise(resolve => {
    const finish = value => {
      clearTimeout(timer);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keydown, true);
      resolve(value);
    };
    const keydown = event => { if (event.key === 'Escape') finish(null); };
    const click = event => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const element = event.target.closest('button,a,input,[role="button"]') || event.target;
      event.preventDefault();
      event.stopImmediatePropagation();
      const unique = selector => document.querySelectorAll(selector).length === 1;
      for (const attr of ['data-testid', 'data-test', 'name', 'autocomplete', 'aria-label']) {
        const value = element.getAttribute(attr);
        if (!value) continue;
        const selector = element.localName + '[' + attr + '="' + CSS.escape(value) + '"]';
        if (unique(selector)) return finish(selector);
      }
      if (element.id && unique('#' + CSS.escape(element.id))) return finish('#' + CSS.escape(element.id));
      const path = [];
      for (let node = element; node?.parentElement; node = node.parentElement) {
        const siblings = Array.from(node.parentElement.children).filter(other => other.localName === node.localName);
        path.unshift(node.localName + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')');
        if (unique(path.join(' > '))) break;
      }
      finish(path.join(' > '));
    };
    const timer = setTimeout(() => finish(null), 30000);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', keydown, true);
  });
}

class ShakthiWebView extends ItemView {
  constructor(leaf, manager) {
    super(leaf);
    this.manager = manager;
    this.plugin = manager.plugin;
    this.state = {};
    this.videoPlaying = false;
    this.ready = false;
    this.closed = false;
  }

  getViewType() { return VIEW_TYPE_SHAKTHI_WEB; }
  getDisplayText() { return this.state.title || 'Shakthi Browser'; }
  getIcon() { return 'globe'; }
  getState() {
    const entry = this.websiteEntry();
    return { ...this.state, ...entry };
  }

  async setState(state, result) {
    const previous = this.state;
    if (previous.url !== state.url || previous.id !== state.id) {
      this.lectureLogin = null;
      this.lectureChecked = null;
    }
    const { bundleId, ...saved } = state;
    this.state = { ...saved, classroomId: saved.classroomId ?? bundleId, startUrl: state.startUrl || state.url };
    const targetUrl = webUrl(state.url);
    if (targetUrl && Number.isFinite(state.seekTo)) targetUrl.hash = 'shakthi-t=' + state.seekTo;
    const target = targetUrl?.href;
    const wasOriginal = this.originalOnly;
    this.originalOnly = Boolean(state.original);
    if (this.wv && target && (wasOriginal || state.original || previous.url !== state.url || previous.id !== state.id || Number.isFinite(state.seekTo))) {
      this.pendingInitialRestore = !state.original;
      if (Number.isFinite(state.seekTo) && this.ready && this.currentUrl() === target) {
        this.pendingInitialRestore = false;
        await this.plugin.memory?.restoreWebviewState(this.wv, this.websiteEntry());
      } else {
        this.navigate(target);
      }
    } else if (!this.wv) {
      this.pendingInitialRestore = !state.original;
    }
    delete this.state.seekTo;
    delete this.state.original;
    await super.setState(state, result);
  }

  websiteEntry() {
    const { store } = this.plugin;
    const classroom = store.getClassroom(this.state.classroomId || store.data.activeClassroomId);
    return classroom?.websites.find(item => this.state.id ? item.id === this.state.id : item.url === this.state.url) || this.state;
  }

  currentUrl() {
    try { return webUrl(this.wv?.getURL())?.href || ''; } catch { return ''; }
  }

  navigate(url) {
    const target = webUrl(url);
    if (!target || !this.wv) return;
    try {
      if (this.attached) void this.wv.loadURL(target.href).catch(() => {});
      else {
        // Obsidian may supply the initial URL after onOpen. Set this before the first src.
        if (inDomain(target, 'youtube.com') || inDomain(target, 'youtu.be')) {
          const prefs = this.wv.getAttribute('webpreferences') || '';
          if (!prefs.includes('autoplayPolicy=')) {
            this.wv.setAttribute('webpreferences', prefs + ',autoplayPolicy=document-user-activation-required');
          }
        }
        this.wv.setAttribute('src', target.href);
      }
    } catch {}
  }

  button(parent, text, callback, iconKey) {
    const button = parent.createEl('button', { text: iconKey ? '' : text });
    if (iconKey) {
      setIcon(button, iconKey);
      button.title = text;
      button.setAttribute('aria-label', text);
      button.classList.add('clickable-icon', 'sh-' + iconKey);
    }
    button.addEventListener('click', () => {
      this.plugin.tracker?.recordActivity();
      Promise.resolve().then(callback).catch(() => new Notice('Shakthi could not complete the browser action.'));
    });
    return button;
  }

  async requestLogin() {
    const url = this.currentUrl();
    if (inDomain(url, 'youtube.com') || inDomain(url, 'youtu.be')) {
      return this.manager.openVivaldiImport();
    }
    if (bareManningLogin(url)) {
      const book = [this.pendingTargetUrl, this.lastReadingUrl, this.state.url, this.state.startUrl]
        .map(webUrl).find(candidate => candidate?.origin === 'https://livebook.manning.com' &&
          !isAuthUrl(candidate));
      this.pendingTargetUrl = null;
      this.loginSubmitted = false;
      this.navigate(book?.href || 'https://livebook.manning.com/');
      return;
    }
    if (await handleLectureLogin(this, url, true)) return;
    if (await this.manager.login.run(this, url, true)) return;
    if (this.closed || this.teaching || this.currentUrl() !== url) return;
    const site = this.plugin.store.getSiteLoginForUrl(url);
    // Let Manning construct its own service URL, including any return parameters.
    if (inDomain(url, 'manning.com')) {
      const message = 'Use Manning’s Sign in on the book page. Check Activity for 1Password status.';
      this.plugin.logActivity?.(message);
      new Notice(message);
      return;
    }
    if (site && !isAuthUrl(url) && webUrl(site.loginUrl)?.protocol === 'https:' && inDomain(site.loginUrl, site.domain)) {
      this.pendingTargetUrl = url;
      this.navigate(site.loginUrl);
    }
  }

  async onOpen() {
    this.closed = false;
    this.pendingInitialRestore = !this.originalOnly;
    this.manager.views.add(this);
    const root = this.contentEl;
    root.empty();
    root.style.display = 'flex';
    root.style.flexDirection = 'column';
    const toolbar = root.createDiv({ cls: 'shakthi-browser-toolbar' });
    toolbar.style.cssText = 'display:flex;gap:4px;flex-wrap:nowrap;align-items:center;padding:4px 6px;border-bottom:1px solid var(--background-modifier-border)';
    this.button(toolbar, 'Back', () => this.wv.canGoBack() && this.wv.goBack(), 'arrow-left');
    this.button(toolbar, 'Forward', () => this.wv.canGoForward() && this.wv.goForward(), 'arrow-right');
    this.button(toolbar, 'Reload', () => this.wv.reload(), 'refresh-cw');
    this.urlInput = toolbar.createEl('input', { attr: { type: 'text', placeholder: 'https://', 'aria-label': 'Web address' } });
    this.urlInput.style.flex = '1 1 0';
    this.urlInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        const text = this.urlInput.value.trim();
        this.navigate(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text);
        this.wv.focus();
      }
    });
    this.furthest = this.button(toolbar, 'Jump to furthest position', () =>
      this.plugin.memory?.restoreWebviewState(this.wv, this.websiteEntry(), { useFurthest: true }), 'arrow-down-to-line');
    this.furthest.hidden = true;
    this.chapterBtn = this.button(toolbar, 'Open or create note', () => this.openCurrentChapterNote(), 'notebook-pen');
    this.chapterBtn.hidden = true;
    this.addButton = this.button(toolbar, 'Add to classroom', () => this.addBookmark(), 'plus');
    this.addButton.hidden = true;
    this.membership = toolbar.createSpan({
      cls: 'shakthi-membership', attr: { role: 'status', 'aria-label': 'In classroom' },
    });
    setIcon(this.membership, 'check-circle-2');
    this.membership.hidden = true;
    this.button(toolbar, 'Insert location in study note', () => this.plugin.insertReference(this), 'link');
    const more = this.button(toolbar, 'More actions', () => {
      const menu = new Menu();
      for (const [label, icon, run] of [
        ['Back', 'arrow-left', () => this.wv.canGoBack() && this.wv.goBack()],
        ['Forward', 'arrow-right', () => this.wv.canGoForward() && this.wv.goForward()],
        ['Reload', 'refresh-cw', () => this.wv.reload()],
        ['Find in page', 'search', () => this.extras?.openFind()],
        ['Open in Obsidian Web Viewer', 'globe', () => this.manager.switchBrowser(this)],
        ['Login', 'key', () => this.requestLogin()],
        ['Teach Login', 'crosshair', () => this.openTeachDrawer()],
        ['Stamp Video', 'video', () => this.plugin.memory.stampVideoToNote(this.wv, this.currentUrl(), this.wv.getTitle())],
        ['Open externally', 'external-link', () => {
          const url = this.currentUrl();
          if (url) return require('electron').shell.openExternal(url);
        }],
      ]) {
        if (toolbar.clientWidth >= 390 && ['Back', 'Forward', 'Reload'].includes(label)) continue;
        menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(() => this.plugin.run(run)));
      }
      if (this.extras) {
        const pct = Math.round(this.extras.getZoom() * 100);
        menu.addSeparator();
        menu.addItem(item => item.setTitle('Zoom in').setIcon('zoom-in').onClick(() => this.extras.zoomIn()));
        menu.addItem(item => item.setTitle('Zoom out').setIcon('zoom-out').onClick(() => this.extras.zoomOut()));
        menu.addItem(item => item.setTitle(`Reset zoom (${pct}%)`).setIcon('rotate-ccw').onClick(() => this.extras.resetZoom()));
        menu.addSeparator();
        const mode = this.extras.getTheme();
        for (const [key, title, icon] of [
          ['auto', 'Theme: Auto', 'monitor'],
          ['light', 'Theme: Light', 'sun'],
          ['dark', 'Theme: Dark', 'moon'],
        ]) {
          menu.addItem(item => item.setTitle(title).setIcon(mode === key ? 'check' : icon)
            .onClick(() => this.plugin.run(() => this.extras.setTheme(key))));
        }
      }
      const bounds = more.getBoundingClientRect();
      menu.showAtPosition({ x: bounds.left, y: bounds.bottom });
    }, 'ellipsis');
    more.setAttribute('aria-haspopup', 'menu');
    this.youtubeAuthRow = root.createDiv({ cls: 'shakthi-youtube-signed-out' });
    this.youtubeAuthRow.hidden = true;
    this.youtubeAuthRow.createSpan({ text: 'YouTube is signed out in Shakti.' });
    const importBtn = this.youtubeAuthRow.createEl('button', { text: 'Import from Vivaldi', attr: { type: 'button' } });
    importBtn.addEventListener('click', () => this.plugin.run(() => this.manager.openVivaldiImport()));
    const dismissBtn = this.youtubeAuthRow.createEl('button', { text: 'Dismiss', attr: { type: 'button' } });
    dismissBtn.addEventListener('click', () => this.manager.dismissYoutubeSignedOutRows());
    this.drawer = root.createDiv({ cls: 'shakthi-login-drawer' });
    this.drawer.hidden = true;

    const wv = root.ownerDocument.createElement('webview');
    wv.className = 'shakthi-browser-webview';
    wv.style.cssText = 'display:flex;flex:1;min-height:0;width:100%';
    configureReader(wv);
    wv.setAttribute('allowpopups', '');
    this.wv = wv;
    this.stopImageCopy = installImageCopy(wv, this.plugin);
    this.extras = attachBrowserExtras(this, root, wv);
    this.drawer.before(this.extras.bar);
    wv.addEventListener('did-start-navigation', event => {
      if (event.isMainFrame === false || event.isSameDocument) return;
      void wv.executeJavaScript(`(${clearLectureAutoplayGuard})()`).catch(() => {});
      this.ready = false;
      this.loadedPageKey = null;
      this.refreshMembership();
      this.videoPlaying = false;
      this.plugin.memory?.markWebviewNavigation?.(wv);
    });
    wv.addEventListener('dom-ready', () => {
      this.attached = true;
      void this.pageReady().catch(() => {});
    });
    wv.addEventListener('did-navigate', event => {
      this.httpError = event.httpResponseCode >= 400;
      if (inDomain(event.url, 'oreilly.com') && !isAuthUrl(event.url) && !this.httpError) {
        void syncStoreAuthSessions(this.plugin).catch(() => {});
      }
    });
    wv.addEventListener('did-navigate-in-page', event => {
      if (event.isMainFrame === false) return;
      const url = event.url || this.currentUrl();
      if (url && pageKey(url) && pageKey(url) === this.loadedPageKey) {
        if (this.urlInput) this.urlInput.value = url;
        return;
      }
      void this.pageReady({ inPage: true }).catch(() => {});
    });
    wv.addEventListener('focus', () => this.plugin.tracker?.recordActivity());
    wv.addEventListener('did-fail-load', event => {
      if (event.isMainFrame !== false && event.errorCode !== -3) this.ready = false;
    });
    this.navigate(this.state.url);
    root.append(wv);
    this.poll = setInterval(() => {
      void this.captureProgress().catch(() => {});
      if (this.ready) void pollActivity(this).catch(() => {});
      if (this.ready && !this.teaching && Date.now() - (this.lastRetry || 0) > 3000) {
        this.lastRetry = Date.now();
        void this.tryLogin().catch(() => {});
      }
    }, 2000);
  }

  async pageReady({ inPage = false } = {}) {
    const url = this.currentUrl();
    if (!url || this.closed) return;
    if (resourceKey(webUrl(url))?.startsWith('youtube:')) {
      await this.wv.executeJavaScript(`(${pauseOnLoad})()`).catch(() => {});
    }
    void this.manager.syncYoutubeSignedOutRow(this, url).catch(() => {});
    this.loadedPageKey = pageKey(url);
    this.urlInput.value = url;
    this.ready = true;
    this.refreshMembership();
    this.plugin.logActivity?.(`Loaded ${webUrl(url)?.hostname || url}`);
    if (await this.tryLogin() || this.currentUrl() !== url || this.closed) return;
    const entry = this.websiteEntry();
    if (!isSameBookOrCourse(entry.startUrl || entry.url, url)) return;
    if (entry.course && inDomain(url, 'youtube.com') && webUrl(url).pathname === '/watch') {
      await this.wv.insertCSS?.('ytd-watch-flexy #comments, ytd-watch-flexy #secondary, ytd-watch-flexy #related { display:none !important } ytd-watch-flexy #primary { max-width:100% !important }')?.catch(() => {});
    }
    this.lastReadingUrl = url;
    if (!inPage && this.pendingInitialRestore) {
      this.pendingInitialRestore = false;
      this.restoring = url;
      try {
        await this.plugin.memory?.restoreWebviewState(this.wv, entry);
      } finally {
        if (this.restoring === url) this.restoring = null;
      }
    }
    if (this.closed || this.currentUrl() !== url) return;
    await this.captureProgress();
    this.showFurthest(entry);
    this.refreshChapterButton(entry, url);
  }

  refreshChapterButton(entry = this.websiteEntry(), url = this.currentUrl()) {
    if (!this.chapterBtn) return;
    const bookNotes = this.plugin.bookNotes;
    const room = this.plugin.getActiveClassroom?.();
    if (!bookNotes || !room || !entry || !url || isAuthUrl(url)) {
      this.chapterBtn.hidden = true;
      return;
    }
    if (entry.course) {
      const item = entry.course.items.find(row => row.id === require('./lecture-progress').lectureKey(url));
      this.chapterBtn.hidden = !item;
      if (item) {
        this.chapterBtn.title = (item.note ? 'Open note: ' : 'Create note: ') + item.title;
        this.chapterBtn.setAttribute('aria-label', this.chapterBtn.title);
      }
      return;
    }
    let source;
    try { source = sourceInfo(entry); } catch { this.chapterBtn.hidden = true; return; }
    const folder = bookNotes.folder(source);
    if (!folder) {
      this.chapterBtn.hidden = true;
      return;
    }
    const suggested = bookNotes.suggestedChapterTitle(url, this.wv?.getTitle?.() || '', source.name);
    const match = bookNotes.matchChapterNote(folder, suggested, url);
    const label = match ? `Open note: ${match.basename}` : `New note${suggested ? ': ' + suggested : ''}`;
    this.chapterBtn.title = label;
    this.chapterBtn.setAttribute('aria-label', label);
    this.chapterBtn.hidden = false;
  }

  async openCurrentChapterNote() {
    const bookNotes = this.plugin.bookNotes;
    const room = this.plugin.getActiveClassroom?.();
    const entry = this.websiteEntry();
    const url = this.currentUrl();
    if (!bookNotes || !room || !entry) return;
    if (entry.course) {
      const item = entry.course.items.find(row => row.id === require('./lecture-progress').lectureKey(url));
      if (item) return require('./course').createLectureNote(this.plugin, room, entry, item);
      return;
    }
    const source = sourceInfo(entry);
    const folder = bookNotes.folder(source);
    if (!folder) return this.plugin.explorer?.promptBookNotes(room, entry, true);
    const suggested = bookNotes.suggestedChapterTitle(url, this.wv?.getTitle?.() || '', source.name);
    const match = bookNotes.matchChapterNote(folder, suggested, url);
    if (match) return this.plugin.layout.openNoteOrCanvasInLeftPane(match.path);
    return this.plugin.explorer?.promptBookNotes(room, entry, true, suggested || '');
  }

  async tryLogin() {
    const url = this.currentUrl();
    if (!url || this.closed || this.teaching) return false;
    // Never interrupt a service callback before Manning consumes its ticket.
    if (inDomain(url, 'manning.com') && webUrl(url).searchParams.has('ticket')) return true;
    if (await handleLectureLogin(this, url)) return true;
    if (!this.lectureLogin && this.pendingTargetUrl && this.loginSubmitted && !isAuthUrl(url)) {
      const site = this.plugin.store.getSiteLoginForUrl(this.pendingTargetUrl);
      if (site && inDomain(url, site.domain)) {
        const target = this.pendingTargetUrl;
        this.pendingTargetUrl = null;
        this.loginSubmitted = false;
        if (pageKey(target) !== pageKey(url)) {
          this.plugin.logActivity?.(`Login finished, returning to ${target}`);
          this.navigate(target);
          return true;
        }
      }
    }
    return this.manager.login.run(this, url);
  }

  showFurthest(entry) {
    const last = entry.scrollState?.ratio || 0;
    const furthest = entry.maxScrollState?.ratio || 0;
    this.furthest.hidden = furthest - last <= 0.10;
  }

  async captureProgress() {
    if (!this.ready || this.closed || this.httpError || this.capturing || this.restoring || !this.plugin.memory) return;
    const wv = this.wv;
    const url = this.currentUrl();
    if (!url || isAuthUrl(url) || this.lectureLogin) return;
    if (this.originalOnly && url === this.state.url) return;
    this.capturing = true;
    try {
      const captured = await this.plugin.memory.captureWebviewState(wv);
      if (!captured || this.closed || this.currentUrl() !== url) return;
      this.videoPlaying = captured.videoPlaying;
      const entry = this.websiteEntry();
      if (!isSameBookOrCourse(entry.startUrl || entry.url, url)) return;
      this.originalOnly = false;
      if (this.plugin.memory.updateWebsiteProgress(entry, captured, url) && entry !== this.state) {
        await this.plugin.store.save();
      }
      this.showFurthest(entry);
    } finally {
      this.capturing = false;
    }
  }

  matchingMaterial(classroom, url) {
    return classroom.websites.find(entry => isSameBookOrCourse(entry.startUrl || entry.url, url));
  }

  refreshMembership() {
    if (!this.addButton || this.closed) return;
    const url = this.ready && this.currentUrl();
    const classroom = this.plugin.getActiveClassroom();
    const available = Boolean(classroom && url && !isAuthUrl(url));
    const saved = available && this.matchingMaterial(classroom, url);
    this.membership.hidden = !saved;
    this.membership.title = saved ? 'Saved in ' + classroom.name : '';
    this.addButton.hidden = !available || Boolean(saved);
  }

  async addBookmark(classroomTarget) {
    const url = this.currentUrl();
    const saved = await savePage(this.plugin, url, this.wv.getTitle(), classroomTarget, 'shakthi');
    if (!saved) return this.refreshMembership();
    const { entry, classroom } = saved;
    if (!this.closed && this.currentUrl() === url && classroom === this.plugin.getActiveClassroom()) {
      this.state = { ...entry, classroomId: classroom.id };
      this.refreshMembership();
      await this.captureProgress();
    }
  }

  openTeachDrawer() {
    if (!this.drawer.hidden) {
      this.drawer.hidden = true;
      return;
    }
    const url = webUrl(this.currentUrl());
    if (url?.protocol !== 'https:') {
      new Notice('Open the HTTPS login page before teaching fields.');
      return;
    }
    this.drawer.hidden = false;
    this.drawer.empty();
    const { store } = this.plugin;
    const site = store.getSiteLoginForUrl(url.href);
    if (!site) {
      const draft = { id: randomUUID(), name: url.hostname, domain: url.hostname, loginUrl: url.href,
        enabled: true, use1Password: true, opItem: '', username: '', passwordSecret: '', taughtSelectors: {} };
      this.button(this.drawer, 'Add login for ' + url.hostname, async () => {
        store.data.siteLogins.push(draft);
        await store.save();
        this.drawer.hidden = true;
        this.openTeachDrawer();
      });
      return;
    }
    const save = async () => {
      this.manager.credentials.clear();
      await store.save();
    };
    const input = this.drawer.createEl('input', { attr: { 'aria-label': '1Password item ID or title', placeholder: '1Password item ID or title' } });
    input.value = site.opItem || '';
    input.addEventListener('change', () => {
      site.opItem = input.value.trim();
      site.use1Password = Boolean(site.opItem);
      void save().catch(() => new Notice('Could not save the login settings.'));
    });
    const keychain = this.drawer.createDiv({ text: 'Keychain Secret' });
    if (typeof SecretComponent === 'function' && this.plugin.app.secretStorage) {
      const secret = new SecretComponent(this.plugin.app, keychain);
      secret.setValue(site.passwordSecret || '').onChange(value => {
        site.passwordSecret = value;
        void save().catch(() => new Notice('Could not save the login settings.'));
      });
    }
    const fields = this.drawer.createDiv();
    fields.hidden = true;
    this.button(this.drawer, 'Teach Fields on Page', () => { fields.hidden = !fields.hidden; });
    const status = this.drawer.createDiv({ attr: { role: 'status' } });
    for (const [field, label] of TEACH_FIELDS) {
      this.button(fields, label, async () => {
        const page = webUrl(this.currentUrl());
        if (page?.protocol !== 'https:' || !inDomain(page, site.domain) || this.teaching) return;
        this.teaching = true;
        status.textContent = 'Click the ' + label.toLowerCase() + ' in the page. Press Escape to cancel.';
        try {
          const picked = executeGuest(this.wv, teachClick, { origin: page.origin });
          this.wv.focus();
          const selector = await picked;
          if (selector) {
            site.taughtSelectors ||= {};
            site.taughtSelectors[field] = selector;
            await save();
          }
          status.textContent = selector ? label + ' saved.' : 'Selection canceled.';
        } finally {
          this.teaching = false;
        }
      });
    }
  }

  async onClose() {
    await this.captureProgress().catch(() => {});
    this.dispose();
  }

  dispose() {
    this.closed = true;
    this.ready = false;
    this.videoPlaying = false;
    clearInterval(this.poll);
    this.manager.views.delete(this);
    this.extras?.dispose();
    this.extras = null;
    this.stopImageCopy?.();
    this.wv?.remove();
    this.wv = null;
  }
}

class WebviewManager {
  constructor(plugin, execOp) {
    this.plugin = plugin;
    this.credentials = new CredentialResolver(plugin, execOp);
    this.login = new AutoLoginRunner(this);
    this.views = new Set();
    this.native = new Map();
    this.youtubePromptDismissed = false;
  }

  openVivaldiImport(deps) {
    return openVivaldiImportDialog(this.plugin, this, deps);
  }

  dismissYoutubeSignedOutRows() {
    this.youtubePromptDismissed = true;
    this.hideYoutubeSignedOutRows();
  }

  hideYoutubeSignedOutRows() {
    for (const view of this.views) {
      if (view.youtubeAuthRow) view.youtubeAuthRow.hidden = true;
    }
  }

  async syncYoutubeSignedOutRow(view, url, deps = {}) {
    if (!view?.youtubeAuthRow) return;
    const show = await shouldShowYoutubeSignedOutRow(url, {
      dismissed: this.youtubePromptDismissed,
      ...deps,
    });
    if (!view.closed && view.currentUrl() === url) {
      view.youtubeAuthRow.hidden = !show;
    }
  }

  registerView() {
    const plugin = this.plugin;
    const { workspace } = plugin.app;
    applyVivaldiUserAgent();
    plugin.registerView(VIEW_TYPE_SHAKTHI_WEB, leaf => new ShakthiWebView(leaf, this));
    const label = 'Add to classroom';
    const buttons = new Map();
    const switches = new Map();
    const chapterButtons = new Map();
    const imageMenus = new Map();
    const supported = view => Boolean(view?.file?.path) ||
      ['webviewer', VIEW_TYPE_SHAKTHI_WEB].includes(view?.getViewType?.());
    const sync = () => {
      if (plugin.unloading) return;
      const views = new Set(workspace.getLeavesOfType('webviewer').map(leaf => leaf.view));
      const guests = new Set([...views].map(view => view.contentEl?.querySelector('webview'))
        .filter(guest => guest?.executeJavaScript));
      for (const [guest, stop] of imageMenus) {
        if (guests.has(guest)) continue;
        stop();
        imageMenus.delete(guest);
      }
      for (const guest of guests) {
        if (!imageMenus.has(guest)) imageMenus.set(guest, installImageCopy(guest, plugin));
      }
      for (const view of this.native.keys()) if (!views.has(view)) this.releaseNative(view);
      workspace.iterateRootLeaves?.(leaf => {
        if (leaf.view?.file?.path) views.add(leaf.view);
      });
      if (workspace.activeLeaf?.view?.file?.path) views.add(workspace.activeLeaf.view);
      for (const [view, button] of buttons) {
        if (views.has(view) && button.isConnected) continue;
        button.remove();
        buttons.delete(view);
        switches.get(view)?.remove();
        switches.delete(view);
        chapterButtons.get(view)?.remove();
        chapterButtons.delete(view);
      }
      for (const view of views) {
        if (buttons.has(view) || !view.addAction) continue;
        const button = view.addAction('bookmark-plus', label, () => plugin.run(() => this.addTab(view)));
        const toolbar = view.getViewType() === 'webviewer' &&
          view.contentEl?.querySelector('.webviewer-toolbar, .webviewer-header, .webviewer-navbar');
        if (toolbar) {
          const chBtn = view.addAction('notebook-pen', 'Open or create note',
            () => plugin.run(() => this.openNativeChapterNote(view)));
          chBtn.hidden = true;
          toolbar.append(chBtn);
          chapterButtons.set(view, chBtn);
          toolbar.append(button);
          const other = view.addAction('arrow-left-right', 'Open in Shakthi Browser',
            () => plugin.run(() => this.switchBrowser(view)));
          toolbar.append(other);
          switches.set(view, other);
          this.refreshNativeChapterButton(view, chBtn);
        }
        buttons.set(view, button);
      }
      for (const [view, chBtn] of chapterButtons) {
        this.refreshNativeChapterButton(view, chBtn);
      }
    };
    workspace.onLayoutReady(sync);
    plugin.registerEvent(workspace.on('layout-change', sync));
    plugin.registerEvent(workspace.on('active-leaf-change', sync));
    plugin.registerEvent(workspace.on('file-open', sync));
    plugin.register(() => {
      for (const stop of imageMenus.values()) stop();
      for (const button of [...buttons.values(), ...switches.values(), ...chapterButtons.values()]) button.remove();
    });
    if (plugin.registerInterval) plugin.registerInterval(setInterval(() => {
      const active = workspace.activeLeaf?.view;
      for (const [view, chBtn] of chapterButtons) this.refreshNativeChapterButton(view, chBtn);
      for (const [view, reader] of this.native) {
        if (reader.closed || reader.state.classroomId !== plugin.store.data.activeClassroomId) continue;
        if (active === view || reader.videoPlaying || reader.pendingRestore) {
          void reader.captureProgress().catch(() => {});
          const entry = reader.websiteEntry();
          if (active === view && reader.ready && entry && isSameBookOrCourse(entry.url, reader.currentUrl())) {
            void pollActivity(reader).catch(() => {});
          }
        }
      }
    }, 2000));
    plugin.addCommand({ id: 'switch-browser', name: 'Open in other browser', checkCallback: checking => {
      const view = workspace.activeLeaf?.view;
      if (!['webviewer', VIEW_TYPE_SHAKTHI_WEB].includes(view?.getViewType?.())) return false;
      if (!checking) plugin.run(() => this.switchBrowser(view));
      return true;
    } });
    plugin.addCommand({ id: 'find-in-web-page', name: 'Find in web page', checkCallback: checking => {
      const view = workspace.activeLeaf?.view;
      if (view?.getViewType?.() !== VIEW_TYPE_SHAKTHI_WEB || !view.extras) return false;
      if (!checking) view.extras.openFind();
      return true;
    } });
    plugin.addCommand({ id: 'import-vivaldi-cookies', name: 'Import Vivaldi cookies',
      callback: () => plugin.run(() => this.openVivaldiImport()) });
    plugin.addCommand({ id: 'add-browser-page', name: label, checkCallback: checking => {
      const view = (workspace.activeLeaf ?? workspace.getMostRecentLeaf?.())?.view;
      if (!supported(view)) return false;
      if (!checking) plugin.run(() => this.addTab(view));
      return true;
    } });
  }

  addTab(view) {
    const plugin = this.plugin;
    const active = plugin.getActiveClassroom();
    if (active) return this.saveTab(view, active);
    const rooms = plugin.store.data.classrooms;
    if (!rooms.length) return new Notice('Create a classroom first.');
    const menu = new Menu();
    for (const room of rooms) {
      menu.addItem(item => item.setTitle(room.name).onClick(() => plugin.run(() =>
        this.saveTab(view, plugin.store.getClassroom(room.id)))));
    }
    const rect = view.containerEl.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left + 20, y: rect.top + 36 });
  }

  async saveTab(view, classroom) {
    if (!classroom) return;
    if (view.file?.path) return this.plugin.explorer.addFileToClassroom(view.file, classroom);
    if (view.getViewType() === VIEW_TYPE_SHAKTHI_WEB) return view.addBookmark(classroom);
    const guest = view.contentEl?.querySelector('webview');
    const url = guest?.getURL?.() || view.getState()?.url;
    const saved = await savePage(this.plugin, url, guest?.getTitle?.() || view.getDisplayText?.(), classroom);
    if (saved) this.bindNative(view, { ...saved.entry, classroomId: classroom.id }, false);
    return saved;
  }

  bindNative(view, state, restore) {
    this.releaseNative(view);
    const reader = new NativeReader(this.plugin, view, state, restore);
    this.native.set(view, reader);
    return reader;
  }

  releaseNative(view) {
    this.native.get(view)?.dispose();
    this.native.delete(view);
  }

  refreshNativeChapterButton(view, chBtn) {
    if (!chBtn) return;
    const bookNotes = this.plugin.bookNotes;
    const room = this.plugin.getActiveClassroom?.();
    if (!bookNotes || !room || view?.getViewType?.() !== 'webviewer') {
      chBtn.hidden = true;
      return;
    }
    const reader = this.readerFor(view);
    const entry = reader?.websiteEntry?.();
    const url = reader?.currentUrl?.();
    if (!entry || !url || isAuthUrl(url)) {
      chBtn.hidden = true;
      return;
    }
    if (entry.course) {
      const item = entry.course.items.find(row => row.id === require('./lecture-progress').lectureKey(url));
      chBtn.hidden = !item;
      if (item) {
        chBtn.title = (item.note ? 'Open note: ' : 'Create note: ') + item.title;
        chBtn.setAttribute('aria-label', chBtn.title);
      }
      return;
    }
    let source;
    try { source = sourceInfo(entry); } catch { chBtn.hidden = true; return; }
    const folder = bookNotes.folder(source);
    if (!folder) {
      chBtn.hidden = true;
      return;
    }
    const title = reader?.wv?.getTitle?.() || view.getDisplayText?.() || '';
    const suggested = bookNotes.suggestedChapterTitle(url, title, source.name);
    const match = bookNotes.matchChapterNote(folder, suggested, url);
    const label = match ? `Open note: ${match.basename}` : `New note${suggested ? ': ' + suggested : ''}`;
    chBtn.title = label;
    chBtn.setAttribute?.('aria-label', label);
    chBtn.hidden = false;
  }

  async openNativeChapterNote(view) {
    const bookNotes = this.plugin.bookNotes;
    const room = this.plugin.getActiveClassroom?.();
    const reader = this.readerFor(view);
    const entry = reader?.websiteEntry?.();
    const url = reader?.currentUrl?.();
    if (!bookNotes || !room || !entry) return;
    if (entry.course) {
      const item = entry.course.items.find(row => row.id === require('./lecture-progress').lectureKey(url));
      if (item) return require('./course').createLectureNote(this.plugin, room, entry, item);
      return;
    }
    const source = sourceInfo(entry);
    const folder = bookNotes.folder(source);
    if (!folder) return this.plugin.explorer?.promptBookNotes(room, entry, true);
    const title = reader?.wv?.getTitle?.() || view.getDisplayText?.() || '';
    const suggested = bookNotes.suggestedChapterTitle(url, title, source.name);
    const match = bookNotes.matchChapterNote(folder, suggested, url);
    if (match) return this.plugin.layout.openNoteOrCanvasInLeftPane(match.path);
    return this.plugin.explorer?.promptBookNotes(room, entry, true, suggested || '');
  }

  async reopenBookmark(room, site, original) {
    const leaves = new Set();
    for (const reader of [...this.views, ...this.native.values()]) {
      if (reader.state.classroomId !== room.id || reader.state.id !== site.id || reader.closed) continue;
      const leaf = reader.view?.leaf || reader.leaf;
      if (!leaves.has(leaf)) {
        leaves.add(leaf);
        await this.openUrlInLeaf(leaf, { ...site, original, classroomId: room.id });
      }
    }
  }

  readerFor(view) {
    if (view?.getViewType?.() !== 'webviewer') return view;
    const existing = this.native.get(view);
    const room = this.plugin.getActiveClassroom();
    const url = existing?.currentUrl() || view.getState()?.url;
    if (existing && existing.state.classroomId === room?.id &&
        (existing.pendingRestore || isSameBookOrCourse(existing.websiteEntry()?.url || existing.state.url, url))) return existing;
    if (existing && studyUrl(url)) existing.managed = false;
    const site = room?.websites.find(item => isSameBookOrCourse(item.url, url));
    if (site) return this.bindNative(view, { ...site, classroomId: room.id }, false);
    if (existing) return existing;
    return new NativeReader(this.plugin, view, { url }, false);
  }

  async switchBrowser(view) {
    const reader = this.readerFor(view);
    const entry = reader.websiteEntry();
    const current = studyUrl(reader.currentUrl())?.href;
    const failed = reader.failed || reader.httpError;
    const url = failed ? entry?.url || current : current || entry?.url;
    if (!studyUrl(url)) throw new Error('Open a study page first.');
    const browser = view.getViewType() === 'webviewer' ? 'shakthi' : 'native';
    const bookmark = entry && isSameBookOrCourse(entry.url, url) ? entry : {};
    await this.openUrlInLeaf(view.leaf, { ...bookmark, url, resumeUrl: null, browser, classroomId: reader.state.classroomId });
  }

  async prefetchClassroomCredentials(classroom) {
    const sites = new Map();
    for (const website of classroom.websites || []) {
      if (browserFor(website, this.plugin.store.data) !== 'shakthi') continue;
      if (webUrl(website.url)?.protocol !== 'https:') continue;
      const site = this.plugin.store.getSiteLoginForUrl(website.url);
      if (site) sites.set(site.domain.toLowerCase(), site);
    }
    const pending = [...sites.values()].map(site => this.credentials.resolve(site));
    await Promise.allSettled(pending);
  }

  async openUrlInLeaf(leaf, item) {
    const browser = browserFor(item, this.plugin.store.data);
    const resume = !item.original && studyUrl(item.resumeUrl) && isSameBookOrCourse(item.url, item.resumeUrl);
    const url = webUrl(resume ? item.resumeUrl : item.url);
    if (!url) throw new Error('Enter an HTTP or HTTPS web address.');
    const classroomId = item.classroomId ?? this.plugin.store.data.activeClassroomId;
    if (browser === 'native') {
      if (Number.isFinite(item.seekTo)) url.hash = 'shakthi-t=' + item.seekTo;
      await leaf.setViewState({ type: 'webviewer', state: { url: url.href, title: item.title, mode: 'webview' }, active: true });
      if (leaf.view?.getViewType?.() !== 'webviewer') throw new Error('Enable Web viewer in Obsidian’s core plugins.');
      if ((item.id && classroomId) || Number.isFinite(item.seekTo)) {
        const reader = this.bindNative(leaf.view, { ...item, url: url.href, classroomId }, !item.original);
        reader.managed = Boolean(item.id);
        void reader.captureProgress().catch(() => {});
      } else {
        this.releaseNative(leaf.view);
      }
      return;
    }
    await leaf.setViewState({
      type: VIEW_TYPE_SHAKTHI_WEB,
      state: { ...item, url: url.href, classroomId },
      active: true,
    });
  }

  isAnyVideoPlaying() {
    const activeId = this.plugin.store.data.activeClassroomId;
    return [...this.views, ...this.native.values()].some(view => view.state.classroomId === activeId && view.videoPlaying);
  }

  getActiveWebView() {
    const { workspace } = this.plugin.app;
    const active = workspace.getMostRecentLeaf?.()?.view;
    if (this.views.has(active)) return active;
    const views = [...this.views].filter(view => view.state.classroomId === this.plugin.store.data.activeClassroomId);
    return views.find(view => view.leaf?.parent?.currentTab === view.leaf) || views[0] || null;
  }

  invalidateCredentials() { this.credentials.clear(); }

  dispose() {
    for (const view of this.native.keys()) this.releaseNative(view);
    for (const view of this.views) view.dispose();
    this.credentials.clear();
    this.login.cooldowns.clear();
    this.login.locks.clear();
  }
}

module.exports = { WebviewManager, ShakthiWebView, CredentialResolver, AutoLoginRunner, VIEW_TYPE_SHAKTHI_WEB, isSameBookOrCourse, sameReaderResource, isAuthUrl, studyUrl };
