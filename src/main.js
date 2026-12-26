const { installVideoPlayer } = require('./lib/video-player');
const { installReferences } = require('./lib/references');
const { installImageResize } = require('./lib/image-resize');
const { installSpeechify } = require('./lib/speechify');
const { installNewTab } = require('./lib/new-tab');
const { syncStoreAuthSessions } = require('./lib/session-sync');
const { BookNotes } = require('./lib/book-notes');
const obsidian = require('obsidian');
const { Notice, Plugin, addIcon } = obsidian;
const { ShakthiStore } = require('./lib/store');
const { ExplorerManager, TRIDENT_SVG_INNER } = require('./lib/explorer');
const { LayoutManager } = require('./lib/layout');
const { WebviewManager } = require('./lib/webview');
const { PositionMemory, parseTimestampFromUrl } = require('./lib/memory');
const { PaperManager } = require('./lib/paper');
const { StudyTracker } = require('./lib/tracker');
const { ShakthiSettingTab } = require('./lib/settings');

module.exports = class ShakthiPlugin extends Plugin {
  async onload() {
    if (typeof addIcon === 'function') {
      addIcon('shakthi-trident', TRIDENT_SVG_INNER);
    }
    this.activityEntries = [];
    this.store = new ShakthiStore(this);
    await this.store.load();
    await syncStoreAuthSessions(this).catch(() => {});
    this.explorer = new ExplorerManager(this);
    this.bookNotes = new BookNotes(this);
    this.layout = new LayoutManager(this);
    this.webviewManager = new WebviewManager(this);
    this.memory = new PositionMemory(this);
    this.paper = new PaperManager(this);
    this.tracker = new StudyTracker(this);
    this.webviewManager.registerView();
    this.layout.start();
    this.explorer.start();
    this.tracker.start();
    this.addSettingTab(new ShakthiSettingTab(this.app, this));
    this.registerStudyCommands();
    require('./lib/course').installRefresh(this);
    require('./lib/topics').installTopics(this);
    installReferences(this);
    installImageResize(this);
    require('./lib/study-images').installStudyImages(this);
    installVideoPlayer(this);
    require('./lib/screen-capture').installScreenCapture(this, obsidian);
    installSpeechify(this);
    require('./lib/note-mode').installNoteMode(this);
    require('./lib/callouts').installCallouts(this, obsidian);
    installNewTab(this);
    const ribbon = this.addRibbonIcon('shakthi-trident', 'Shakthi', () => this.run(() => this.explorer.showClassrooms()));
    ribbon.classList.toggle('shakthi-ribbon', true);
    this.logActivity('Shakthi ready');
    this.app.workspace.onLayoutReady(() => {
      if (this.unloading) return;
      const classroom = this.getActiveClassroom();
      this.paper.applyClassroomSurface(classroom);
      if (classroom) this.run(() => this.layout.activateClassroom(classroom.id, { restore: true }));
    });
  }

  logActivity(message) {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    this.activityEntries ||= [];
    if (this.activityEntries[0]?.message === message) return;
    this.activityEntries.unshift({ time, message });
    if (this.activityEntries.length > 40) this.activityEntries.length = 40;
    this.explorer?.updateActivityLog?.();
  }

  getActiveClassroom() {
    return this.store.getClassroom(this.store.data.activeClassroomId);
  }

  async onClassroomChanged() {
    this.refreshClassroomUi();
  }

  refreshClassroomUi() {
    if (this.unloading) return;
    this.paper.applyClassroomSurface(this.getActiveClassroom());
    this.explorer.refresh(true);
    this.syncNoteMode?.();
  }

  renderPaperSelector(container, classroom) {
    if (!classroom) {
      const data = this.store.data;
      return this.paper.renderSwatchSelector(container, data.defaultPaperPreset, data.defaultReaderOverlay,
        ({ presetId, readerOverlay }) => this.run(async () => {
          data.defaultPaperPreset = presetId;
          data.defaultReaderOverlay = readerOverlay;
          await this.store.save();
          this.refreshClassroomUi();
        }));
    }
    return this.paper.renderSwatchSelector(container, classroom.paperPreset, classroom.paperOverlayOnReader,
      ({ presetId, readerOverlay }) => this.run(async () => {
        const current = this.store.getClassroom(classroom.id);
        if (!current) return;
        current.paperPreset = presetId;
        current.paperOverlayOnReader = readerOverlay;
        await this.store.save();
        this.logActivity(`Paper surface set to ${presetId}`);
        this.refreshClassroomUi();
      }));
  }

  registerStudyCommands() {
    this.addCommand({ id: 'new-classroom', name: 'New classroom',
      callback: () => this.explorer.promptNewClassroom() });
    this.addCommand({ id: 'exit-classroom', name: 'Exit study classroom',
      callback: () => this.run(() => this.layout.exitClassroom()) });
    this.addCommand({ id: 'toggle-classroom-layout', name: 'Toggle full and split panes', checkCallback: checking => {
      const classroom = this.getActiveClassroom();
      if (!classroom) return false;
      if (!checking) this.run(() => this.layout.toggleLayout());
      return true;
    } });
    require('./lib/lecture-progress').registerLectureCommands(this);
    this.addCommand({ id: 'stamp-pdf-page', name: 'Stamp current PDF page into study note', checkCallback: checking => {
      const leaf = this.app.workspace.getMostRecentLeaf?.() ?? this.app.workspace.activeLeaf;
      if (!this.memory.capturePdfLeafState(leaf)) return false;
      if (!checking) this.run(() => this.memory.stampPdfPageToNote(leaf));
      return true;
    } });
    this.addCommand({
      id: 'toggle-study-focus',
      name: 'Toggle focus between study note and reader',
      hotkeys: [{ modifiers: ['Mod', 'Shift'], key: ' ' }],
      checkCallback: checking => {
        if (!this.layout.group('left') && !this.layout.group('right')) return false;
        if (!checking) this.layout.toggleStudyFocus();
        return true;
      },
    });
    this.registerMarkdownPostProcessor(container => {
      for (const anchor of container.querySelectorAll('a[href*="#shakthi-t="]')) {
        const url = new URL(anchor.href);
        if (!['http:', 'https:'].includes(url.protocol)) continue;
        const videoTime = parseTimestampFromUrl(url.href);
        if (videoTime === null) continue;
        url.hash = '';
        anchor.addEventListener('click', event => {
          if (this.unloading || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          event.stopPropagation();
          this.run(() => this.layout.openWebsiteOrPdfInRightPane({
            kind: 'web', url: url.href, title: anchor.textContent, videoTime, seekTo: videoTime,
          }));
        });
      }
    });
    if (globalThis.document) {
      this.registerDomEvent(globalThis.document, 'click', event => {
        if (this.unloading || event.defaultPrevented || event.button !== 0 ||
            event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const anchor = event.target?.closest?.('.markdown-reading-view a, .markdown-preview-view a, .markdown-source-view a, .cm-content a');
        const note = event.target?.closest?.('.sh-note-mode');
        const room = note && this.getActiveClassroom();
        const token = !anchor && room && this.livePreviewLink(event.target, note);
        if (!anchor && !token) return;
        const href = token || anchor.getAttribute('data-href') || anchor.getAttribute('href');
        const parsed = (room && this.layout.webLinkItem(href, anchor?.textContent || event.target.textContent))
          || this.resolvePdfLinkClick(href);
        if (!parsed) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.run(() => room ? this.layout.openResourceLink(room, parsed)
          : this.layout.openWebsiteOrPdfInRightPane(parsed));
      }, true);
    }
  }

  livePreviewLink(target, note) {
    const link = target.closest('.is-live-preview .cm-underline');
    if (!link) return null;
    const view = this.app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view.containerEl === note)?.view;
    const editor = view?.editor;
    if (!editor?.cm?.contentDOM.contains(link)) return null;
    const pos = editor.offsetToPos(editor.cm.posAtDOM(link));
    const token = editor.getClickableTokenAt?.(pos);
    return token?.type === 'external-link' || token?.type === 'internal-link' ? token.text : null;
  }

  resolvePdfLinkClick(anchor) {
    const raw = typeof anchor === 'string' ? anchor : anchor?.getAttribute?.('data-href') || anchor?.getAttribute?.('href') || '';
    if (!raw || /^(?:https?|mailto|javascript):/i.test(raw)) return null;
    const hashIdx = raw.indexOf('#');
    const linkPart = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const hashPart = hashIdx >= 0 ? raw.slice(hashIdx) : '';
    let decoded = linkPart;
    try { decoded = decodeURIComponent(linkPart); } catch {}
    if (!/\.pdf$/i.test(decoded)) return null;
    const sourcePath = this.app.workspace?.activeLeaf?.view?.file?.path || '';
    const { metadataCache, vault } = this.app;
    let file = metadataCache?.getFirstLinkpathDest?.(decoded, sourcePath)
      || metadataCache?.getFirstLinkpathDest?.(linkPart, sourcePath)
      || vault?.getAbstractFileByPath?.(decoded);
    if (!file && vault?.getAllLoadedFiles) {
      const lower = decoded.split('/').pop().toLowerCase();
      file = vault.getAllLoadedFiles().find(f => !f.children && f.name?.toLowerCase() === lower);
    }
    if (!file?.path || !/\.pdf$/i.test(file.path)) return null;
    const pageMatch = /(?:^|[#&?])page=(\d+)/i.exec(hashPart);
    const page = pageMatch ? Number(pageMatch[1]) : undefined;
    const zoomMatch = /(?:^|[#&?])offset=[^&#]*,[^&#]*,(\d+(?:\.\d+)?)/i.exec(hashPart);
    const zoom = zoomMatch ? Number(zoomMatch[1]) : undefined;
    return {
      kind: 'pdf',
      file: file.path,
      ...(Number.isFinite(page) && page > 0 ? { page } : {}),
      ...(Number.isFinite(zoom) && zoom > 0 ? { zoom } : {}),
      ...(hashPart ? { subpath: hashPart } : {}),
    };
  }

  async onExternalSettingsChange() {
    const incoming = await this.loadData();
    if (this.unloading) return;
    const previousId = this.store.data.activeClassroomId;
    const previousRoom = this.getActiveClassroom();
    const previousLayoutSig = JSON.stringify([previousRoom?.savedLayout, previousRoom?.manualLayout]);
    const previousLogins = JSON.stringify(this.store.data.siteLogins);
    this.store.mergeExternalData(incoming);
    await syncStoreAuthSessions(this).catch(() => {});
    const classroom = this.getActiveClassroom();
    if (JSON.stringify(this.store.data.siteLogins) !== previousLogins) {
      this.webviewManager.invalidateCredentials();
    }
    const nextLayoutSig = JSON.stringify([classroom?.savedLayout, classroom?.manualLayout]);
    const layoutUpdatedRemotely = classroom && classroom.id === previousId && nextLayoutSig !== previousLayoutSig;
    if (classroom && (classroom.id !== previousId || layoutUpdatedRemotely)) {
      await this.layout.activateClassroom(classroom.id, { restore: true });
    }
    this.refreshClassroomUi();
  }

  run(action) {
    return Promise.resolve().then(action).catch(error => {
      console.error('[Shakthi]', error);
      this.logActivity('Error: ' + (error.message || 'Action failed'));
      new Notice(error.message || 'Shakthi could not complete the action');
    });
  }

  onunload() {
    this.unloading = true;
    this.layout?.stop();
    this.tracker?.stop();
    this.webviewManager?.dispose();
    this.paper?.stop?.();
    this.explorer?.stop();
  }
};
