// Adapt the core Web Viewer without replacing its webview or login session.
class NativeReader {
  constructor(plugin, view, state, restore) {
    this.plugin = plugin;
    this.view = view;
    this.state = state;
    this.pendingRestore = restore;
    this.originalOnly = Boolean(state.original);
    this.videoPlaying = false;
    this.onReady = () => {
      this.plugin.memory.markWebviewNavigation(this.guest);
      if (this.pendingRestore) void this.captureProgress().catch(() => {});
    };
    this.onNavigate = event => {
      this.failed = event.httpResponseCode >= 400;
      if (!this.failed && typeof event.url === 'string' && event.url.includes('oreilly.com')) {
        const { syncStoreAuthSessions } = require('./session-sync');
        void syncStoreAuthSessions(this.plugin).catch(() => {});
      }
    };
    this.onFailure = event => {
      if (event.isMainFrame !== false && event.errorCode !== -3) this.failed = true;
    };
  }

  get wv() { return this.view.contentEl?.querySelector('webview'); }
  get ready() { return Boolean(this.wv && this.currentUrl()); }
  get closed() { return this.disposed || this.view.leaf?.view !== this.view || this.plugin.unloading; }
  attach(guest) {
    if (guest === this.guest) return;
    this.guest?.removeEventListener('dom-ready', this.onReady);
    this.guest?.removeEventListener('did-navigate', this.onNavigate);
    this.guest?.removeEventListener('did-fail-load', this.onFailure);
    this.guest = guest;
    this.failed = false;
    guest?.addEventListener('dom-ready', this.onReady);
    guest?.addEventListener('did-navigate', this.onNavigate);
    guest?.addEventListener('did-fail-load', this.onFailure);
  }

  dispose() {
    this.disposed = true;
    this.attach(null);
  }
  currentUrl() {
    try { return this.wv?.getURL?.() || this.view.getState()?.url || ''; }
    catch { return ''; }
  }

  websiteEntry() {
    if (!this.state.id) return null;
    const room = this.plugin.store.getClassroom(this.state.classroomId);
    return room?.websites.find(site => site.id === this.state.id);
  }

  async captureProgress() {
    if (this.busy || this.closed) return;
    const { studyUrl, isSameBookOrCourse } = require('./webview');
    const guest = this.wv;
    this.attach(guest);
    const url = this.currentUrl();
    const entry = this.websiteEntry();
    if (this.originalOnly && url === this.state.url) return;
    if (this.failed || !guest || !studyUrl(url) || !isSameBookOrCourse(entry?.url || this.state.url, url)) {
      this.videoPlaying = false;
      return;
    }
    this.busy = true;
    try {
      if (guest.isLoadingMainFrame?.()) return;
      this.originalOnly = false;
      const { memory, store } = this.plugin;
      if (this.pendingRestore) {
        this.pendingRestore = false;
        memory.markWebviewNavigation(guest);
        if (url === this.state.url) await memory.restoreWebviewState(guest, entry || this.state);
        return;
      }
      if (!entry) return;
      const original = entry.url;
      const sample = await memory.captureWebviewState(guest);
      if (this.closed || guest !== this.wv || url !== this.currentUrl() ||
          entry !== this.websiteEntry() || original !== entry.url) return;
      this.videoPlaying = Boolean(sample?.videoPlaying);
      if (memory.updateWebsiteProgress(entry, sample, url)) await store.save();
    } finally { this.busy = false; }
  }
}

module.exports = { NativeReader };
