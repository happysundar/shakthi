const { renderCalendar, renderPanelTouchHistory, paintTouchHistory } = require('./calendar');
const { browserFor, labels } = require('./browser');
const { ROOT, sourceInfo, filename } = require('./book-notes');
const { renderBookBranch } = require('./book-branch');
const { hasMaterial, fields, isDone, activeMaterials, editMaterial, excluded } = require('./materials');
const { Menu, Notice, Modal, Setting, setIcon, FuzzySuggestModal } = require('obsidian');
const { normalizeClassroom } = require('./store');
const { classroomStyle, readClipboardCover, TONES, TONE_LABELS, ICON_CHOICES } = require('./classroom-style');
const { randomUUID } = require('node:crypto');

// 100x100 viewBox SVG inner content for Obsidian addIcon('shakthi-trident', ...)
const TRIDENT_SVG_INNER = `<g stroke="none">
  <circle cx="50" cy="50" r="48" fill="#00766c"/>
  <path fill="#fff" d="M46 84V61Q18 56 17 29L29 37Q33 48 46 50V34L38 29 50 11 62 29 54 34V50Q67 48 71 37L83 29Q82 56 54 61V84Z"/>
  <path fill="#ffd265" d="M11 61Q32 62 43 82Q21 82 11 61M89 61Q68 62 57 82Q79 82 89 61"/>
</g>`;

function prependIcon(el, key) {
  const icon = el.createSpan({ cls: 'shakthi-btn-icon', attr: { 'aria-hidden': 'true' } });
  setIcon(icon, key);
  el.prepend(icon);
}

function isVideoWebsite(item) {
  const url = String(item?.url || '').toLowerCase();
  if (url.includes('livebook.manning.com/') || url.includes('learning.oreilly.com/library/view/')) return false;
  return url.includes('youtube.com/') || url.includes('youtu.be/') || (item?.videoTime >= 1);
}

function formatSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = String(s % 60).padStart(2, '0');
  return `${m}:${r}`;
}

function classifyVaultItem(file) {
  if (!file || !file.path || file.path === '/') return null;
  if (Array.isArray(file.children)) return 'folderPaths';
  const ext = String(file.extension || file.path.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf') return 'pdfPaths';
  if (ext === 'canvas') return 'canvasPaths';
  return 'notePaths';
}

class ExplorerManager {
  constructor(plugin) {
    this.plugin = plugin;
    this.hidden = false;
    this.peekAllFiles = false;
    this.openFolders = new Set();
    this.expandedBooks = new Set();
    this.closedGroups = new Set(['Done']);
    this.views = new Map();
  }

  start() {
    const { workspace } = this.plugin.app;
    workspace.onLayoutReady(() => this.refresh(true));
    this.plugin.registerEvent(workspace.on('layout-change', () => this.refresh()));
    this.plugin.registerEvent(this.plugin.app.vault.on('modify', file => {
      if (file.extension === 'pdf' && this.plugin.getActiveClassroom()?.pdfPaths.includes(file.path))
        this.refresh(true);
    }));
    this.plugin.registerEvent(workspace.on('file-menu', (menu, file) => this.addFileMenu(menu, file)));
    this.plugin.registerEvent(workspace.on('editor-menu', (menu, _editor, view) => {
      if (view?.file) this.addFileMenu(menu, view.file);
    }));
  }

  async showClassrooms() {
    const { workspace } = this.plugin.app;
    const [leaf] = workspace.getLeavesOfType('file-explorer');
    if (!leaf) return new Notice('Enable Files in Obsidian’s core plugins to open Shakthi.');
    await workspace.revealLeaf(leaf);
    if (this.page === 'classrooms' && !this.hidden && !this.plugin.getActiveClassroom?.()) {
      this.hidden = true;
      this.refresh(true);
      return;
    }
    this.hidden = false;
    this.page = 'classrooms';
    this.peekAllFiles = false;
    this.refresh(true);
    const panel = this.views.get(leaf.view)?.panel;
    panel?.scrollIntoView({ block: 'start' });
    panel?.querySelector('[aria-current="true"], .sh-class-choice')?.focus();
  }

  async exitShakthi() {
    if (this.plugin.getActiveClassroom?.()) await this.plugin.layout.exitClassroom();
    this.hidden = true;
    this.page = null;
    this.peekAllFiles = false;
    this.refresh(true);
  }

  refresh(force = false) {
    if (this.plugin.unloading) return;
    const { app, store } = this.plugin;
    for (const view of this.plugin.webviewManager.views) view.refreshMembership();
    const classroom = store.getClassroom(store.data.activeClassroomId);
    if (this.courseDraft && !classroom?.websites.includes(this.courseDraft.site)) this.courseDraft = null;
    if (classroom?.id !== this.previousId) {
      if (classroom) this.hidden = false;
      this.peekAllFiles = false;
      this.page = null;
      this.courseDraft = null;
      this.selectedDate = null;
      this.openFolders.clear();
      this.expandedBooks.clear();
      this.focusBook = this.currentChapter = null;
      this.closedGroups = new Set(['Done']);
    }
    this.previousId = classroom?.id;

    // Keep the native explorer available in Vault mode or when Shakthi is closed.
    const hideNativeVaultTree = Boolean(!this.hidden && classroom && !this.peekAllFiles);
    const views = new Set(app.workspace.getLeavesOfType('file-explorer')
      .filter(leaf => !leaf.isDeferred).map(leaf => leaf.view));
    for (const view of this.views.keys()) {
      if (!views.has(view)) this.restore(view);
    }
    for (const view of views) {
      const attached = !this.views.has(view);
      if (attached) this.attach(view);
      const entry = this.views.get(view);
      entry.container.classList.toggle('shakthi-hide-native-tree', hideNativeVaultTree);
      entry.panel.hidden = Boolean(this.hidden);
      if (this.hidden) continue;
      const panelKey = JSON.stringify([
        store.data.classrooms.map(({ id, name, icon, tone, cover, archived }) => [id, name, icon, tone, cover?.length || 0, archived]),
        classroom?.id, Boolean(classroom?.manualLayout), classroom?.savedLayout?.mode, this.peekAllFiles, classroom?.paperPreset, classroom?.paperOverlayOnReader,
        classroom?.websites.map(({ id, title, url, videoTime, browser, course, asLink }) => [id, title, url, course ? course.refreshed : videoTime, browser, !!asLink]),
        classroom?.pdfPaths, classroom?.pdfStates, classroom?.canvasPaths, classroom?.notePaths, classroom?.folderPaths,
        classroom?.websites.filter(site => site.course).map(site => Object.entries(site.lectures || {})
          .map(([key, record]) => [key, record.override, record.automatic, !!record.ranges?.length])),
        classroom?.pdfChapters, classroom?.chapterDirs, classroom?.chapterNotes, classroom?.supplements, classroom?.topicLinks,
        classroom?.activeBookKey, classroom?.bookLayouts, classroom?.doneMaterials, classroom?.removedMaterials, [...this.openFolders],
      ]);
      if (force || attached || entry.panelKey !== panelKey) {
        entry.panelKey = panelKey;
        this.render(entry.panel, classroom);
      } else {
        this.updateActivityLog();
      }
    }
  }

  attach(view) {
    const parent = view.containerEl.querySelector('.nav-files-container') || view.containerEl;
    const panel = parent.ownerDocument.createElement('section');
    panel.className = 'shakthi-classroom-panel';
    parent.prepend(panel);
    this.views.set(view, { container: parent, panel });
  }

  restore(view) {
    const entry = this.views.get(view);
    if (!entry) return;
    this.views.delete(view);
    entry.container.classList.remove('shakthi-hide-native-tree');
    entry.panel.disposeIndex?.();
    entry.panel.remove();
  }

  stop() {
    for (const view of this.views.keys()) this.restore(view);
  }

  run(action) {
    return Promise.resolve().then(action).catch(error => {
      console.error('[Shakthi]', error);
      new Notice('Shakthi: ' + error.message);
    });
  }

  render(panel, classroom) {
    panel.disposeIndex?.();
    panel.disposeIndex = null;
    const previous = panel.contains(panel.ownerDocument.activeElement) && panel.ownerDocument.activeElement;
    const scrollTop = panel.parentElement?.scrollTop;
    const focusKey = previous?.dataset?.shakthiControl;
    panel.classList.toggle('sh-hide-toolbar', !this.peekAllFiles && Boolean(classroom || this.page === 'classrooms'));
    panel.replaceChildren();
    const { layout, store, tracker } = this.plugin;

    const action = (parent, key, icon, label, handler) => {
      const button = parent.createEl('button', { text: label });
      button.dataset.shakthiControl = key;
      prependIcon(button, icon);
      if (handler) button.onclick = () => this.run(handler);
      return button;
    };
    const header = panel.createDiv({ cls: 'sh-heading' });
    const brand = header.createEl('button', {
      cls: 'sh-brand', text: 'Shakthi',
      attr: { type: 'button', title: 'Show classrooms', 'aria-label': 'Shakthi, show classrooms' },
    });
    brand.dataset.shakthiControl = 'home';
    prependIcon(brand, 'shakthi-trident');
    brand.onclick = () => this.showClassrooms();
    const show = page => {
      this.page = page;
      this.peekAllFiles = page === 'vault';
      this.refresh(true);
    };
    const shortcuts = header.createDiv({ cls: 'sh-shortcuts' });
    const shortcut = (key, icon, label, handler, parent = shortcuts) => {
      const button = action(parent, key, icon, '', handler);
      button.title = label;
      button.setAttribute('aria-label', label);
      return button;
    };
    const vault = shortcut('vault', 'folder-open', 'Vault', () => show(this.page === 'vault' ? null : 'vault'));
    vault.setAttribute('aria-pressed', String(this.page === 'vault'));
    const activity = this.page === 'activity';
    const calendar = shortcut('activity', 'calendar-days', activity ? 'Close activity' : 'Activity',
      () => show(activity ? null : 'activity'));
    calendar.setAttribute('aria-pressed', String(activity));
    if (classroom) {
      const save = shortcut('save-layout', 'save', 'Save layout', async () => {
        save.disabled = true;
        try {
          await layout.saveLayout(classroom.id);
          new Notice('Saved layout for ' + classroom.name);
        } finally { save.disabled = false; }
      });
    }
    shortcut('new', 'plus', 'New classroom', () => this.promptNewClassroom());
    const newBtn = shortcuts.querySelector('[data-shakthi-control="new"]');
    const appControls = shortcuts.createDiv({ cls: 'sh-app-controls' });
    if (classroom) {
      const modes = [
        ['split', 'Split', 'columns-2'],
        ['full', 'Full', 'maximize'],
        ['normal', 'Normal', 'panels-top-left'],
      ];
      const current = modes.find(([mode]) => mode === classroom.savedLayout?.mode) || modes[0];
      const view = action(appControls, 'layout', current[2], 'View');
      view.title = 'Layout: ' + current[1];
      setIcon(view.createSpan(), 'chevron-down');
      const menu = this.toolbarPopover(panel, view, 'View', 158);
      menu.addClass('sh-view-menu');
      for (const [mode, label, icon] of modes) {
        const choice = action(menu, 'layout-' + mode, icon, label, async () => {
          menu.hidePopover();
          view.focus();
          await layout.toggleLayout(mode, classroom.id);
        });
        if (mode === current[0]) setIcon(choice.createSpan({ cls: 'sh-selected-mode' }), 'check');
      }
    }
    const tools = shortcut('tools', 'settings', 'Preferences', null, appControls);
    this.renderTools(panel, tools, classroom, action);
    shortcut('exit', 'x', classroom ? 'Exit classroom and close Shakthi' : 'Close Shakthi',
      () => this.exitShakthi(), appControls);
    if (this.page === 'logs') {
      const line = panel.createDiv({ cls: 'sh-count' });
      line.createEl('strong', { text: 'Logs' });
      action(line, 'close-logs', 'x', 'Close', () => show(this.beforeLogs || null));
      panel.createDiv({ cls: 'shakthi-activity-list' });
      this.updateActivityLog();
      return;
    }
    if (!classroom && this.page === 'vault') return;
    if (!classroom && this.page === 'activity') {
      panel.createDiv({ text: 'Open a classroom to see its activity.' });
      action(panel, 'choose', 'library', 'Classrooms', () => show('classrooms'));
      return;
    }
    const activeRooms = (store?.data?.classrooms || []).filter(room => !room.archived);
    if (!classroom || this.page === 'classrooms') {
      panel.createEl('strong', { text: 'Classrooms' });
      const archivedRooms = store.data.classrooms.filter(room => room.archived);
      const renderRoomRow = (parent, room) => {
        const active = room.id === classroom?.id;
        const style = classroomStyle(room);
        const choice = parent.createEl('button');
        choice.dataset.shakthiControl = 'enter-' + room.id;
        choice.dataset.tone = style.tone;
        choice.addClass('sh-class-choice');
        if (room.archived) choice.addClass('sh-archived');
        if (style.cover) {
          choice.addClass('sh-has-cover');
          const img = choice.createEl('img', { cls: 'sh-class-cover', attr: { src: style.cover, alt: '' } });
          img.setAttribute('aria-hidden', 'true');
        } else {
          const tile = choice.createSpan({ cls: 'sh-class-tile', attr: { 'aria-hidden': 'true' } });
          setIcon(tile, style.icon);
        }
        choice.createSpan({ cls: 'sh-class-name', text: room.name });
        choice.onclick = () => this.run(async () => {
          if (!active) await layout.activateClassroom(room.id);
          this.page = null;
          this.refresh(true);
        });
        if (!room.archived) {
          choice.draggable = true;
          choice.ondragstart = event => {
            this.draggedRoomId = room.id;
            event.dataTransfer?.setData('text/plain', room.id);
          };
          choice.ondragover = event => {
            if (this.libraryDrag?.item?.field && this.libraryDrag.room !== room) {
              event.preventDefault();
              event.stopPropagation();
              if (event.dataTransfer) event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
              choice.dataset.linkHint = (event.altKey ? 'Copy to ' : 'Move to ') + room.name;
              return;
            }
            if (!this.draggedRoomId || this.draggedRoomId === room.id) return;
            event.preventDefault();
            choice.addClass('sh-drag-over');
          };
          choice.ondragleave = () => {
            delete choice.dataset.linkHint;
            choice.removeClass?.('sh-drag-over');
          };
          choice.ondrop = event => {
            delete choice.dataset.linkHint;
            choice.removeClass?.('sh-drag-over');
            if (this.libraryDrag?.item?.field && this.libraryDrag.room !== room) {
              event.preventDefault();
              event.stopPropagation();
              const drag = this.libraryDrag;
              this.libraryDrag = null;
              const op = event.altKey ? 'copy' : 'move';
              this.page = null;
              this.run(() => this.changeMaterial(drag.room, drag.item.field, drag.item.value, op, room));
              return;
            }
            const fromId = this.draggedRoomId;
            this.draggedRoomId = null;
            if (fromId && fromId !== room.id) this.run(() => this.reorderClassroomTo(fromId, room.id));
          };
          choice.ondragend = () => { this.draggedRoomId = null; choice.removeClass?.('sh-drag-over'); };
        }
        choice.oncontextmenu = event => this.openClassroomMenu(event, room, activeRooms, choice.ownerDocument);
        choice.onpaste = event => {
          event.preventDefault();
          event.stopPropagation();
          this.pasteCoverEvent(event, room);
        };
        if (active) {
          choice.setAttribute('aria-current', 'true');
          choice.createEl('small', { text: 'Current' });
        }
        setIcon(choice.createSpan({ cls: 'sh-arrow' }), 'chevron-right');
      };
      for (const room of activeRooms) renderRoomRow(panel, room);
      if (!activeRooms.length) panel.createDiv({ text: 'Create a classroom for a book or topic.' });
      if (archivedRooms.length) {
        const details = panel.createEl('details', { cls: 'sh-archived-classrooms' });
        details.createEl('summary', { text: `Archived (${archivedRooms.length})` });
        const list = details.createDiv({ cls: 'sh-archived-list' });
        for (const room of archivedRooms) renderRoomRow(list, room);
      }
      return;
    }
    const activeStyle = classroomStyle(classroom);
    const picker = panel.createEl('button');
    picker.dataset.shakthiControl = 'classroom';
    picker.dataset.tone = activeStyle.tone;
    picker.setAttribute('aria-label', 'Switch classroom: ' + classroom.name);
    picker.addClass('sh-switch');
    if (activeStyle.cover) {
      picker.addClass('sh-has-cover');
      const img = picker.createEl('img', { cls: 'sh-class-cover', attr: { src: activeStyle.cover, alt: '' } });
      img.setAttribute('aria-hidden', 'true');
    } else {
      const tile = picker.createSpan({ cls: 'sh-class-tile', attr: { 'aria-hidden': 'true' } });
      setIcon(tile, activeStyle.icon);
    }
    picker.createSpan({ cls: 'sh-class-name', text: classroom.name });
    picker.onclick = () => this.run(() => this.showClassrooms());
    picker.oncontextmenu = event => this.openClassroomMenu(event, classroom, activeRooms, picker.ownerDocument);
    picker.onpaste = event => {
      event.preventDefault();
      event.stopPropagation();
      this.pasteCoverEvent(event, classroom);
    };
    setIcon(picker.createSpan({ cls: 'sh-arrow' }), 'chevron-down');
    const tray = panel.createDiv({ cls: 'sh-drop-tray' });
    tray.hidden = true;
    const bindTrayTarget = (btn, targetRoom) => {
      const describe = option => {
        const item = this.libraryDrag?.item;
        if (!item?.field || (targetRoom && hasMaterial(targetRoom, item.field, item.value))) return;
        const verb = option ? 'Copy' : 'Move';
        return targetRoom ? verb : verb + ' to new';
      };
      btn.shDropHint = describe;
      btn.ondragover = event => {
        const label = describe(event.altKey);
        if (!label) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
        btn.dataset.linkHint = label;
      };
      btn.ondragleave = event => {
        if (event?.relatedTarget && btn.contains?.(event.relatedTarget)) return;
        delete btn.dataset.linkHint;
      };
      btn.ondrop = event => {
        delete btn.dataset.linkHint;
        const drag = this.libraryDrag;
        if (!describe(event.altKey)) return;
        event.preventDefault();
        event.stopPropagation();
        this.libraryDrag = null;
        tray.hidden = true;
        panel.classList?.remove('sh-dragging');
        const op = event.altKey ? 'copy' : 'move';
        if (targetRoom) this.run(() => this.changeMaterial(drag.room, drag.item.field, drag.item.value, op, targetRoom));
        else this.run(() => this.createClassroomFromMaterial(drag.room, drag.item.field, drag.item.value, op, drag.item.title));
      };
    };
    if (newBtn) bindTrayTarget(newBtn, null);
    bindTrayTarget(picker, null);
    tray.createEl('small', { cls: 'sh-drop-tip' });
    const newTrayBtn = action(tray, 'drop-new-room', 'plus', 'New classroom', null);
    newTrayBtn.classList.add('sh-drop-target');
    bindTrayTarget(newTrayBtn, null);
    for (const room of activeRooms) {
      if (room.id === classroom.id) continue;
      const roomStyle = classroomStyle(room);
      const roomBtn = action(tray, 'drop-room-' + room.id, roomStyle.icon, room.name, null);
      roomBtn.classList.add('sh-drop-target');
      roomBtn.dataset.tone = roomStyle.tone;
      bindTrayTarget(roomBtn, room);
    }

    if (activity) {
      renderCalendar(panel.createDiv({ cls: 'sh-calendar' }), this, classroom);
    } else if (this.page === 'add') {
      action(panel, 'back', 'arrow-left', 'Back to classroom', () => show(null));
      action(panel, 'course', 'list-video', 'Add course', () => this.editWebsite(classroom, null, null, true));
      action(panel, 'link', 'globe', 'Website or video', () => this.promptAddWebsite(classroom.id));
      action(panel, 'file', 'folder-open', 'Note, PDF, canvas or folder', () => this.pickMaterial(classroom.id));
    } else if (this.page) {
      panel.createDiv({ text: 'Right-click a file or folder below to add it to this classroom.' });
    } else {
      this.renderLibrary(panel, classroom, action, show);
      renderPanelTouchHistory(panel, this, classroom);
    }
    const controls = [...panel.querySelectorAll('[data-shakthi-control]')];
    if (focusKey) (controls.find(el => el.dataset.shakthiControl === focusKey) ??
      controls.find(el => el.dataset.shakthiControl === (this.page ? 'back' : 'add')))?.focus({ preventScroll: true });
    if (panel.parentElement && scrollTop && !this.page) panel.parentElement.scrollTop = scrollTop;
  }

  toolbarPopover(panel, trigger, label, maxWidth) {
    const menu = panel.createDiv({ cls: 'sh-tools', attr: { popover: 'auto', role: 'group', 'aria-label': label } });
    trigger.type = 'button';
    trigger.popoverTargetElement = menu;
    menu.addEventListener('beforetoggle', event => {
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (!open) return;
      const { clientWidth, clientHeight } = panel.ownerDocument.documentElement;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(maxWidth, clientWidth - 16);
      const below = clientHeight - rect.bottom - 12;
      const above = rect.top - 12;
      Object.assign(menu.style, {
        width: width + 'px',
        left: Math.max(8, Math.min(rect.right - width, clientWidth - width - 8)) + 'px',
        top: below >= above ? (rect.bottom + 4) + 'px' : 'auto',
        bottom: below >= above ? 'auto' : (clientHeight - rect.top + 4) + 'px',
        maxHeight: Math.max(above, below) + 'px',
      });
    });
    return menu;
  }

  renderTools(panel, trigger, classroom, action) {
    const menu = this.toolbarPopover(panel, trigger, 'Preferences', 236);
    this.plugin.renderPaperSelector(menu, classroom);
    const { layout } = this.plugin;
    const item = (key, icon, label, run) => action(menu, key, icon, label, async () => {
      menu.hidePopover();
      trigger.focus();
      await run();
    });
    const logs = () => item('logs', 'scroll-text', 'Logs', () => {
      if (this.page === 'logs') this.page = this.beforeLogs || null;
      else {
        this.beforeLogs = this.page;
        this.page = 'logs';
      }
      this.peekAllFiles = this.page === 'vault';
      this.refresh(true);
    });
    const { sections, openPreferences } = require('./settings');
    for (const section of sections) {
      item('preferences-' + section.key, section.icon, section.title + '…', () => openPreferences(this.plugin, section));
    }
    if (!classroom) return logs();
    const restore = item('restore-layout', 'history', 'Restore saved layout', async () => {
      await layout.restoreLayout(classroom.id);
      new Notice('Restored saved layout for ' + classroom.name);
    });
    restore.disabled = !classroom.manualLayout;
    if (restore.disabled) restore.title = 'Save a layout first.';
    item('reset', 'columns-2', 'Reset split layout', () => layout.activateClassroom(classroom.id, { reset: true }));
    const fontButton = item('font', 'type', 'Note font · ' + (classroom.noteFont || 'Vault'), () =>
      require('./study-options').fontOptions(this, classroom));
    fontButton.classList.add('sh-font-menu-action');
    logs();
  }

  renderLibrary(panel, classroom, action, show) {
    const { store, layout, app } = this.plugin;
    const { websites, pdfPaths, notePaths, canvasPaths, folderPaths } = activeMaterials(classroom);
    const library = require('./classroom-library').libraryFor(this, classroom, { websites, pdfPaths, notePaths, folderPaths });
    const finished = fields.flatMap(field => classroom[field].filter(value => isDone(classroom, value))
      .map(value => ({ field, value })));
    const total = websites.length + pdfPaths.length + notePaths.length + canvasPaths.length + folderPaths.length;
    const line = panel.createDiv({ cls: 'sh-count' });
    line.createEl('strong', { text: total + (total === 1 ? ' item' : ' items') + (finished.length ? ' active' : ' in class') });
    action(line, 'add', 'plus', 'Add material', () => show('add'));
    if (this.lastEdit?.rooms.includes(classroom)) {
      const feedback = panel.createDiv({ cls: 'sh-count' });
      feedback.createEl('small', { text: this.lastEdit.message });
      action(feedback, 'undo', 'undo-2', 'Undo', () => this.undoMaterial());
    }
    if (!total && !finished.length) {
      panel.createDiv({ text: 'This classroom is empty. Add a book, link, video, note, canvas or folder.' });
    }
    const list = panel.createDiv({ cls: 'sh-list' });
    const group = (title, count) => {
      const alwaysShow = ['Done', 'Books', 'Topic notes'].includes(title);
      if (!count && !alwaysShow && !['Courses', 'Video and links', 'Folders'].includes(title)) return;
      const section = list.createEl('details');
      if (!count && !alwaysShow) section.classList.add('sh-drop-only-group');
      section.open = !this.closedGroups.has(title);
      const summary = section.createEl('summary', { text: title });
      prependIcon(summary, 'chevron-right');
      summary.createEl('small', { text: String(count) });
      library.sectionTarget?.(summary, title);
      section.ontoggle = () => {
        if (section.isConnected) this.closedGroups[section.open ? 'delete' : 'add'](title);
      };
      return section;
    };
    panel.dataset.bookPrefix ||= `sh-book-${randomUUID()}`;
    let branchNumber = 0;
    const activeBook = library.books.find(b => b.key === classroom.activeBookKey) || library.books[0] || null;
    const resolveBookNote = book => {
      const entry = classroom.bookLayouts?.[book.key] || (book.originKey && classroom.bookLayouts?.[book.originKey]);
      for (const candidate of [entry?.savedLayout?.activeLeftFile, entry?.pinnedNote]) {
        if (candidate && !excluded(classroom, candidate) && app.vault.getAbstractFileByPath(candidate)) return candidate;
      }
      if (book.files?.length) {
        const latest = book.files.reduce((best, file) =>
          !best || (file?.stat?.mtime ?? 0) >= (best?.stat?.mtime ?? 0) ? file : best, null);
        return latest?.path || book.files[0].path;
      }
      if (book.folder) {
        const idxPath = this.plugin.bookNotes?.indexPath(book.folder);
        if (idxPath && !excluded(classroom, idxPath) && app.vault.getAbstractFileByPath(idxPath)) return idxPath;
      }
      const linked = (classroom.topicLinks || []).find(l => l.book === book.key && !excluded(classroom, l.topic));
      if (linked && app.vault.getAbstractFileByPath(linked.topic)) return linked.topic;
      return null;
    };
    const row = (parent, icon, title, meta, open, field, value) => {
      const wrap = parent.createDiv({ cls: 'sh-material' });
      const button = wrap.createEl('button', { cls: 'sh-row' });
      button.dataset.kind = icon;
      prependIcon(button, icon);
      const text = button.createSpan();
      text.createSpan({ text: title });
      const subtitle = text.createEl('small', { text: meta });
      if (icon === 'folder') setIcon(button.createSpan({ cls: 'sh-arrow' }), 'chevron-right');
      if (icon === 'notebook-pen' || icon === 'panels-top-left') {
        button.title = 'Open in notes tab';
      }
      button.onclick = event => this.run(() => open(event));
      if (!field && icon !== 'book-open') return button;
      const notes = this.plugin.bookNotes;
      const source = icon === 'book-open' || (field === 'websites' && URL.canParse(value.startUrl || value.url))
        ? sourceInfo(value) : null;
      const candidate = source && field && library.sources.get(source.key);
      const resource = candidate?.value === value ? candidate : null;
      const book = resource && library.books.includes(resource) ? resource : null;
        const item = resource
          ? Object.assign(resource, { field, title })
          : field === 'folderPaths' || (field === 'notePaths' && /\.md$/i.test(value))
            ? { kind: field === 'folderPaths' ? 'folder' : 'topic', path: value, field, value, title }
            : field
              ? { field, value, title, course: Boolean(value?.course), key: value?.course ? 'course:' + value.id : null }
              : null;
        if (item) library.drag(button, item);
      if (book) {
        wrap.classList.add('sh-library-book');
        if (!focused && activeBook === book) wrap.setAttribute('aria-current', 'true');
        require('./book-focus').renderBookFormats(subtitle, book, setIcon);
        button.dataset.shakthiControl = 'book-' + book.key;
        button.onclick = event => this.run(() =>
          layout.activateBook ? layout.activateBook(classroom.id, book) : open(event));
        library.target(wrap, book);
      } else if (value?.course && !isDone(classroom, value)) {
        library.target(wrap, value);
      }
      const getFolder = () => notes.folder(source, classroom);
      const openIndex = () => getFolder() ? this.run(() => notes.open(classroom, value))
        : this.promptBookNotes(classroom, value, false);
      const addNote = () => this.promptBookNotes(classroom, value, true);
      if (book && focused === book) {
        button.title = 'Open ' + (source.pdf || new URL(source.url).hostname);
        const { renderBookFocus } = require('./book-focus');
        renderBookFocus(parent, {
          book, explorer: this, library, panel, prefix: panel.dataset.bookPrefix, action, openIndex, addNote,
          renderExtras: body => {
            for (const extra of book.extras) {
              if (extra.pdf) fileRow(body, extra.value, 'pdfPaths');
              else websiteRow(body, extra.value);
            }
            if (!book.folder) return;
            const node = app.vault.getAbstractFileByPath(book.folder);
            for (const file of require('./folder-items').directChildren(node)) {
              if (excluded(classroom, file.path)) continue;
              if (file.children) folderRow(body, file.path, book.folder);
              else if (!/\.md$/i.test(file.path)) fileRow(body, file.path, null);
            }
          },
        });
      } else if (book || (value?.course && !isDone(classroom, value))) {
        wrap.classList.add('sh-outline-head');
        text.classList.add('sh-outline-label');
        require('./outline').renderOutline({ explorer: this, room: classroom, material: book || value,
          button, wrap, icon: setIcon, Menu, library, openBook: open });
      } else if (source && (!resource || (!book && !library.sources.has(classroom.supplements?.[resource.key])))) {
        renderBookBranch(wrap, {
          title, key: field === 'websites' ? value.id || value.url : value,
          id: `${panel.dataset.bookPrefix}-${branchNumber++}`, expanded: this.expandedBooks,
          icon: setIcon, getFolder, chapters: folder => notes.chapters(folder),
          openIndex, addNote, video: source.video,
          openNote: path => this.run(() => layout.openNoteOrCanvasInLeftPane(path)),
        });
      }
      if (book && !focused) {
        const details = action(wrap, 'details-' + book.key, 'book-open', 'Details', () => navigate(book.key));
        details.classList.add('sh-book-details');
        details.setAttribute('aria-label', 'Details for ' + title);
      }
      const more = wrap.createEl('button', { cls: 'sh-more', attr: {
        'aria-label': 'Actions for ' + title, 'aria-haspopup': 'menu', title: 'Material actions',
      } });
      setIcon(more, 'ellipsis');
      if (book && !focused && activeBook === book) {
        const strip = wrap.createDiv({ cls: 'sh-book-pair-strip' });
        const notePath = resolveBookNote(book);
        const noteName = notePath ? notePath.split('/').pop().replace(/\.(md|canvas)$/i, '') : 'Choose note…';
        const notePill = strip.createEl('button', {
          cls: 'sh-book-note-pill',
          attr: {
            type: 'button',
            title: notePath ? 'Note: ' + notePath + ' (click to change)' : 'Pin or create a note for ' + title,
            'aria-label': notePath ? 'Note for ' + title + ': ' + noteName : 'Choose note for ' + title,
          },
        });
        notePill.dataset.shakthiControl = 'book-note-' + book.key;
        prependIcon(notePill, 'file-text');
        notePill.createSpan({ cls: 'sh-book-note-label', text: noteName });
        notePill.onclick = event => {
          event.stopPropagation?.();
          this.promptBookNotePicker(classroom, book);
        };
        const savePill = strip.createEl('button', {
          cls: 'sh-book-save-pill',
          text: 'Save view',
          attr: {
            type: 'button',
            title: 'Save current note and reading position for ' + title,
            'aria-label': 'Save view for ' + title,
          },
        });
        savePill.dataset.shakthiControl = 'save-book-' + book.key;
        prependIcon(savePill, 'save');
        savePill.onclick = event => {
          event.stopPropagation?.();
          this.run(async () => {
            savePill.disabled = true;
            try {
              await layout.saveBookLayout(classroom.id, book.key);
              new Notice('Saved view for ' + title);
            } finally {
              savePill.disabled = false;
            }
          });
        };
      }
      more.onclick = button.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        const menu = new Menu();
        const completed = isDone(classroom, value);
        const apply = (op, target) => this.run(() => this.changeMaterial(classroom, field, value, op, target));
        const add = (label, icon, handler) => menu.addItem(item =>
          item.setTitle(label).setIcon(icon).onClick(handler));
        if (!completed) library.actions(add, item);
        if (!completed && item?.kind === 'topic' && library.topicPaths.includes(value)) {
          add('Unpin from Topic notes', 'pin-off', () => apply('unpin'));
        }
        if (book && classroom.hiddenOutlineEntries?.[book.key]?.length)
          add('Show hidden entries', 'eye', () => this.run(() =>
            require('./outline-tree').setHidden(this, classroom, book.key, [])));
        if (book && require('./web-outline').publisher(book.url))
          add('Refresh outline', 'refresh-cw', () => this.run(() =>
            require('./web-outline').refreshWebBook(this, classroom, book, open)));
        if (book && !focused) {
          add('Open book', 'book-open-text', () => this.run(() =>
            layout.activateBook ? layout.activateBook(classroom.id, book) : open()));
          add('Save book view', 'save', () => this.run(async () => {
            await layout.saveBookLayout(classroom.id, book.key);
            new Notice('Saved view for ' + title);
          }));
          if (classroom.bookLayouts?.[book.key]?.manualLayout) {
            add('Restore saved book view', 'history', () => this.run(async () => {
              await layout.restoreBookLayout(classroom.id, book.key);
              new Notice('Restored saved view for ' + title);
            }));
          }
          add('Pin note to book…', 'file-text', () => this.promptBookNotePicker(classroom, book));
        }
        if (value?.course) {
          add('Rename course…', 'pencil', () => this.promptRenameMaterialName(classroom, value));
          if ((value.course.items || []).length > 1) {
            add('Split lectures into course…', 'scissors', () =>
              this.promptSplitCoursePicker(classroom, value));
          }
          if (value.course.provider === 'youtube' && !this.courseDraft)
            add('Reorder lectures', 'list-ordered', () => {
              const original = value.course.items.map(item => item.id);
              this.courseDraft = { site: value, original, order: [...original] };
              this.refresh(true);
            });
          add('Add resource…', 'plus', () => require('./lecture-materials').promptMaterial(
            { explorer: this, room: classroom, material: value }, null));
          add('Open course index', 'book-open-text', () => this.run(() =>
            layout.openNoteOrCanvasInLeftPane(value.course.folder + '/Index.md')));
          add('Refresh course', 'refresh-cw', () => this.run(() =>
            require('./course').refreshCourse(this.plugin, classroom, value)));
          if (value.course.provider === 'coursera') add('Link existing lecture notes…', 'folder-open', () => {
            const explorer = this;
            const picker = new class extends FuzzySuggestModal {
              getItems() { return app.vault.getAllFolders().filter(folder => folder.path !== '/'); }
              getItemText(folder) { return folder.path; }
              onChooseItem(folder) {
                explorer.run(async () => {
                  const count = await require('./course').linkNotes(explorer.plugin, classroom, value, folder.path);
                  new Notice(count ? 'Linked ' + count + ' lecture notes.' : 'No new unique lecture links found.');
                });
              }
            }(app);
            picker.setPlaceholder('Choose a folder with Coursera lecture links');
            picker.open();
          });
        } else if (source && (!resource || book || !library.sources.has(classroom.supplements?.[resource.key]))) {
          const indexFile = book && require('./book-index').findIndex(this.plugin, book);
          if (book) add(indexFile ? 'Open index' : 'Save index as Markdown…', 'book-open-text',
            indexFile ? () => this.run(() => layout.openNoteOrCanvasInLeftPane(indexFile.path)) : openIndex);
          else add(getFolder() ? 'Open notes index' : 'Create book notes…', 'book-open-text', openIndex);
          add(source.video ? 'Create video note…' : 'New note…', 'file-plus', addNote);
          if (field) menu.addSeparator();
        }
        if (!field) return menu.showAtMouseEvent(event);
        if (field === 'websites') {
          if (!value.course) {
            add('Edit title and URL…', 'pencil', () => this.editWebsite(classroom, value));
            const rawUrl = value.startUrl || value.url;
            if (require('./course').playlistId(rawUrl) || require('./coursera').courseraSlug(rawUrl)) {
              add('Import as course…', 'list-video', () => this.run(async () => {
                await require('./course').importCourse(this.plugin, classroom, rawUrl, value.title, value.browser);
                const idx = classroom.websites.indexOf(value);
                if (idx >= 0) classroom.websites.splice(idx, 1);
                await store.save();
                this.refresh(true);
              }));
            }
          }
          const other = browserFor(value, store.data) === 'native' ? 'shakthi' : 'native';
          const openWith = options => this.run(() => layout.openWebsiteOrPdfInRightPane({ ...value, kind: 'web', ...options }));
          add('Open original URL', 'house', () => openWith({ original: true }));
          add(`Open in ${labels[other]} browser`, 'external-link', () => openWith({ browser: other }));
          menu.addSeparator();
        }
        if (!completed && field) {
          const listArr = classroom[field];
          const idx = Array.isArray(listArr) ? listArr.indexOf(value) : -1;
          if (idx > 0) {
            add('Move up', 'arrow-up', () => this.run(() => this.reorderMaterial(classroom, field, idx, idx - 1)));
          }
          if (idx >= 0 && idx < listArr.length - 1) {
            add('Move down', 'arrow-down', () => this.run(() => this.reorderMaterial(classroom, field, idx, idx + 1)));
          }
        }
        add(completed ? 'Restore' : 'Mark as done', completed ? 'undo-2' : 'circle-check',
          () => apply(completed ? 'restore' : 'done'));
        for (const op of ['move', 'copy']) {
          const label = op === 'move' ? 'Move to classroom' : 'Copy to classroom';
          add(label, op === 'move' ? 'folder-input' : 'copy', () => {
            const newItem = { isNew: true, name: `New classroom from "${title}"…` };
            const picker = new class extends FuzzySuggestModal {
              getItems() { return [newItem, ...store.data.classrooms.filter(r => r.id !== classroom.id)]; }
              getItemText(room) { return room.name; }
              onChooseItem(room) {
                if (room.isNew) explorer.promptClassroomFromMaterial(classroom, field, value, op, title);
                else apply(op, room);
              }
            }(app);
            const explorer = this;
            picker.setPlaceholder(label);
            picker.open();
          });
        }
        menu.addSeparator();
        add('Remove from classroom', 'circle-minus', () => apply('remove'));
        const rect = more.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom });
      };
      return button;
    };
    const focused = library.books.find(book => book.key === this.focusBook);
    if (!focused) this.focusBook = null;
    const reading = focused ? list.createDiv({ cls: 'sh-book-focus' }) : group('Books', library.books.length);
    const navigate = key => {
      this.focusBook = key;
      this.bookTab = 0;
      this.refresh(true);
      const control = key ? 'focus-back' : 'details-' + focused.key;
      [...panel.querySelectorAll('[data-shakthi-control]')].find(el => el.dataset.shakthiControl === control)?.focus();
    };
    if (focused) action(reading, 'focus-back', 'arrow-left', 'All books', () => navigate(null));
    const websiteRow = (parent, site) => {
      const video = isVideoWebsite(site);
      let host = '';
      try { host = new URL(site.url).hostname; } catch {}
      row(parent, video ? 'circle-play' : 'globe', site.title || site.url,
        video ? 'Video · ' + formatSec(site.videoTime) : 'Website · ' + host,
        () => layout.openWebsiteOrPdfInRightPane({ ...site, kind: 'web' }), 'websites', site);
    };

    const fileRow = (parent, path, field) => {
      const { icon, name, type } = require('./folder-items').describeFile(path);
      const pdf = icon === 'book-open';
      if (!pdf && icon !== 'notebook-pen' && icon !== 'panels-top-left') {
        return row(parent, icon, name, type, () => {
          const file = app.vault.getAbstractFileByPath(path);
          if (file) return app.workspace.getLeaf('tab').openFile(file);
        }, field, path);
      }
      const state = classroom.pdfStates[path];
      row(parent, icon, name,
        pdf && state?.page ? 'PDF · Page ' + state.page : type,
        event => pdf ? layout.openWebsiteOrPdfInRightPane({ ...state, kind: 'pdf', file: path })
          : layout.openNoteOrCanvasInLeftPane(path), field, path);
    };
    const courses = websites.filter(site => site.course);
    const others = websites.filter(site => {
      if (site.course) return false;
      const key = safeSourceKey(site);
      const src = key && library.sources.get(key);
      if (!src || src.value !== site) return true;
      return !library.books.includes(src) && !library.sources.has(classroom.supplements?.[src.key]);
    });
    function safeSourceKey(site) {
      try { return sourceInfo(site).key; } catch { return null; }
    }
    const folderRow = (parent, path, root = path) => {
      const expanded = this.openFolders.has(path);
      const folder = row(parent, 'folder', path.split('/').pop(), 'Folder', () => {
        this.openFolders[expanded ? 'delete' : 'add'](path);
        this.refresh(true);
      }, root === path ? 'folderPaths' : null, path);
      folder.dataset.shakthiControl = 'folder-' + path;
      folder.setAttribute('aria-expanded', String(expanded));
      if (expanded) {
        const expandedDone = isDone(classroom, root);
        const children = parent.createDiv({ cls: 'sh-children' });
        const node = app.vault.getAbstractFileByPath(path);
        for (const file of require('./folder-items').directChildren(node)) {
          if (!expandedDone && excluded(classroom, file.path)) continue;
          if (Array.isArray(file.children)) {
            if (expandedDone || library.folders.has(root) || !library.isBookFolder(file.path)) folderRow(children, file.path, root);
            continue;
          }
          if (!expandedDone && library.folders.has(root) && /\.md$/i.test(file.path)) continue;
          fileRow(children, file.path, null);
        }
        if (!children.childElementCount) children.createSpan({ text: 'No files here' });
      }
    };
    for (const book of focused ? [focused] : library.books) {
      if (book.pdf) fileRow(reading, book.value, 'pdfPaths');
      else websiteRow(reading, book.value);
    }
    if (!library.books.length) reading.createEl('small', { text: 'Add a website or PDF to start a book.' });
    const courseGroup = group('Courses', courses.length);
    for (const site of courses) row(courseGroup, 'list-video', site.title,
      (site.course.provider === 'coursera' ? 'Coursera' : 'YouTube') + ' · ' + site.course.items.length + ' lectures', () => {}, 'websites', site);
    const localMedia = notePaths.filter(path => !/\.md$/i.test(path));
    const topics = group('Topic notes', library.topicPaths.length);
    action(topics, 'new-topic', 'plus', 'New topic', library.createTopic);
    for (const path of library.topicPaths) library.topicRow(topics, path, row);
    const otherGroup = group('Video and links', others.length + localMedia.length);
    for (const site of others) websiteRow(otherGroup, site);
    for (const path of localMedia) fileRow(otherGroup, path, 'notePaths');
    const writing = group('Canvases', canvasPaths.length);
    for (const path of canvasPaths) fileRow(writing, path, 'canvasPaths');
    const loose = folderPaths.filter(path => !library.isBookFolder(path));
    const folders = group('Folders', loose.length);
    for (const path of loose) folderRow(folders, path);
    const done = group('Done', finished.length);
    done.addClass('sh-done');
    if (!finished.length) done.createDiv({ cls: 'sh-done-empty', text: 'Use the three dots on a material to mark it as done.' });
    for (const { field, value } of finished) {
      if (field === 'websites') websiteRow(done, value);
      else if (field === 'folderPaths') folderRow(done, value);
      else fileRow(done, value, field);
    }
  }

  changeMaterial(room, field, value, op, target) {
    const { store, layout } = this.plugin;
    return layout.enqueue(async () => {
      if (room === this.plugin.getActiveClassroom()) await layout.snapshot(room);
      if ([room, target].some(r => r && store.getClassroom(r.id) !== r)) {
        throw new Error('Classroom changed. Please try again.');
      }
      const change = editMaterial(room, field, value, op, target);
      try { await store.save(); }
      catch (error) { change.undo(); throw error; }
      const message = { done: 'Moved to Done', restore: 'Restored to classroom',
        unpin: 'Unpinned from Topic notes', remove: 'Removed from classroom', move: 'Moved to ' + target?.name,
        copy: 'Copied to ' + target?.name }[op];
      this.lastEdit = { ...change, message };
      if (op === 'restore') this.closedGroups = new Set(['Done']);
      this.plugin.logActivity(message + ' · ' + (value.title || value.url || value));
      this.refresh(true);
    });
  }

  undoMaterial() {
    const { store, layout } = this.plugin;
    const edit = this.lastEdit;
    return layout.enqueue(async () => {
      if (!edit || edit !== this.lastEdit || edit.rooms.some(r => store.getClassroom(r.id) !== r)) {
        throw new Error('Classroom changed. Undo is no longer available.');
      }
      edit.undo();
      this.lastEdit = null;
      this.refresh(true);
      await store.save();
    });
  }

  pickMaterial(id) {
    const { app, store } = this.plugin;
    const room = store.getClassroom(id);
    if (!room) return;
    const { openMaterialTree } = require('./material-tree');
    openMaterialTree(app, room, classifyVaultItem, files => this.run(async () => {
      const current = store.getClassroom(id);
      if (!current) throw new Error('Classroom no longer exists.');
      for (const file of files) {
        const paths = current[classifyVaultItem(file)];
        if (paths && !paths.includes(file.path)) paths.push(file.path);
      }
      await store.save();
      this.page = null;
      this.refresh(true);
    }));
  }

  refreshActivity() {
    if (this.plugin.unloading) return;
    const room = this.plugin.getActiveClassroom();
    for (const { panel } of this.views.values()) {
      if (room) {
        const touch = panel.querySelector('.shakthi-touch-history');
        if (touch) paintTouchHistory(touch, this, room);
      }
      if (this.page !== 'activity' || !room) continue;
      const root = panel.querySelector('.sh-calendar');
      if (root) renderCalendar(root, this, room);
    }
  }

  updateActivityLog() {
    for (const { panel } of this.views.values()) {
      const list = panel.querySelector?.('.shakthi-activity-list');
      if (!list) continue;
      list.replaceChildren();
      const entries = this.plugin.activityEntries || [];
      if (!entries.length) {
        list.createDiv({ cls: 'shakthi-empty-hint', text: 'Ready. Select an item or classroom.' });
        continue;
      }
      for (const { time, message } of entries.slice(0, 12)) {
        const row = list.createDiv({ cls: 'shakthi-activity-entry' });
        row.createSpan({ cls: 'shakthi-activity-time', text: time });
        row.createSpan({ text: message });
      }
    }
  }

  createClassroomFromMaterial(sourceRoom, field, value, op, rawName) {
    const { store, layout } = this.plugin;
    return layout.enqueue(async () => {
      if (sourceRoom === this.plugin.getActiveClassroom()) await layout.snapshot(sourceRoom);
      if (store.getClassroom(sourceRoom.id) !== sourceRoom) throw new Error('Classroom changed. Please try again.');
      const base = (rawName || value?.title || (typeof value === 'string' ? value.split('/').pop().replace(/\.[^.]+$/, '') : 'New classroom')).trim();
      let name = base;
      for (let n = 2; store.data.classrooms.some(r => !r.archived && r.name.toLowerCase() === name.toLowerCase()); n++) {
        name = `${base} ${n}`;
      }
      const id = randomUUID();
      const newRoom = normalizeClassroom({
        id, name,
        paperPreset: sourceRoom.paperPreset || 'none',
        paperOverlayOnReader: sourceRoom.paperOverlayOnReader ?? true,
        noteFont: sourceRoom.noteFont,
        noteSize: sourceRoom.noteSize,
        dailyGoal: { text: '', targetMinutes: 0, completedDate: null },
      });
      if (value?.course) {
        newRoom.icon = 'graduation-cap';
        newRoom.tone = 'course';
        newRoom.expandedOutlines = [value.id];
      }
      const srcIdx = store.data.classrooms.indexOf(sourceRoom);
      const insertIdx = srcIdx >= 0 ? srcIdx + 1 : store.data.classrooms.length;
      store.data.classrooms.splice(insertIdx, 0, newRoom);
      let change;
      try {
        change = editMaterial(sourceRoom, field, value, op, newRoom);
        await store.save();
      } catch (error) {
        change?.undo?.();
        const idx = store.data.classrooms.indexOf(newRoom);
        if (idx >= 0) store.data.classrooms.splice(idx, 1);
        throw error;
      }
      const message = (op === 'move' ? 'Moved to ' : 'Copied to ') + newRoom.name;
      this.lastEdit = {
        rooms: change.rooms,
        message,
        undo: () => {
          change.undo();
          const idx = store.data.classrooms.indexOf(newRoom);
          if (idx >= 0) store.data.classrooms.splice(idx, 1);
        },
      };
      this.plugin.logActivity(message + ' · ' + (value?.title || value?.url || value));
      this.refresh(true);
    });
  }

  promptClassroomFromMaterial(sourceRoom, field, value, op, defaultName) {
    if (typeof Modal !== 'function') return;
    const modal = new Modal(this.plugin.app);
    modal.setTitle(op === 'move' ? 'Move to new classroom' : 'Copy to new classroom');
    const form = modal.contentEl.createEl('form');
    const input = form.createEl('input', {
      attr: { type: 'text', value: defaultName || 'New classroom', required: '', 'aria-label': 'Classroom name' },
    });
    input.style.cssText = 'width:100%;margin-bottom:12px';
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    actions.createEl('button', { text: op === 'move' ? 'Create and move' : 'Create and copy', cls: 'mod-cta', attr: { type: 'submit' } });
    form.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return new Notice('Enter a classroom name.');
      this.run(async () => {
        await this.createClassroomFromMaterial(sourceRoom, field, value, op, name);
        modal.close();
      });
    };
    modal.open();
    input.focus();
    input.select();
  }

  promptSplitCourse(room, sourceSite, lectureIds, defaultTitle) {
    if (typeof Modal !== 'function') return;
    const modal = new Modal(this.plugin.app);
    modal.setTitle(`Move ${lectureIds.length} ${lectureIds.length === 1 ? 'lecture' : 'lectures'} to new course`);
    const form = modal.contentEl.createEl('form');
    const input = form.createEl('input', {
      attr: { type: 'text', value: defaultTitle || (sourceSite.title + ' · Part 2'), required: '', 'aria-label': 'New course title' },
    });
    input.style.cssText = 'width:100%;margin-bottom:12px';
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    actions.createEl('button', { text: 'Create course and move', cls: 'mod-cta', attr: { type: 'submit' } });
    form.onsubmit = event => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return new Notice('Enter a course title.');
      this.run(async () => {
        await require('./course').splitCourseLectures(this.plugin, room, sourceSite, lectureIds, title);
        modal.close();
      });
    };
    modal.open();
    input.focus();
    input.select();
  }

  promptSplitCoursePicker(room, sourceSite) {
    if (typeof Modal !== 'function') return;
    const { app } = this.plugin;
    const modal = new Modal(app);
    modal.setTitle('Split lectures into another course');
    const root = modal.contentEl;
    root.classList.add('sh-picker');
    const selected = new Set();
    let lastIndex = null;
    function element(parent, tag, text = '') {
      const el = parent.ownerDocument.createElement(tag);
      el.textContent = text;
      parent.append(el);
      return el;
    }
    const otherCourses = (room.websites || []).filter(s => s.course && s !== sourceSite);
    const destRow = element(root, 'div');
    const destSelect = element(destRow, 'select');
    destSelect.style.cssText = 'flex:1;min-width:0';
    const newOpt = element(destSelect, 'option', 'New course…');
    newOpt.value = '__new__';
    for (const c of otherCourses) {
      const opt = element(destSelect, 'option', 'Move to: ' + (c.title || c.url));
      opt.value = c.id;
    }
    const titleInput = element(root, 'input');
    titleInput.type = 'text';
    titleInput.placeholder = 'New course title';
    titleInput.value = sourceSite.title + ' · Part 2';
    titleInput.setAttribute('aria-label', 'New course title');
    destSelect.onchange = () => {
      titleInput.hidden = destSelect.value !== '__new__';
    };
    const search = element(root, 'input');
    search.type = 'search';
    search.placeholder = 'Filter lectures… (Shift-click to select a range)';
    search.setAttribute('aria-label', 'Filter lectures');
    const listEl = element(root, 'section');
    const footer = element(root, 'footer');
    const count = element(footer, 'span');
    count.setAttribute('aria-live', 'polite');
    element(footer, 'button', 'Cancel').onclick = () => modal.close();
    const moveBtn = element(footer, 'button', 'Move');
    moveBtn.className = 'mod-cta';
    const items = sourceSite.course.items || [];
    function update() {
      count.textContent = selected.size + ' of ' + items.length + ' selected';
      moveBtn.disabled = !selected.size || selected.size === items.length;
      moveBtn.textContent = selected.size ? 'Move ' + selected.size : 'Move';
    }
    function render() {
      listEl.replaceChildren();
      const query = search.value.trim().toLowerCase();
      const visible = items.filter(item => !query || item.title.toLowerCase().includes(query));
      visible.forEach((item, idx) => {
        const label = element(listEl, 'label');
        const box = element(label, 'input');
        box.type = 'checkbox';
        box.checked = selected.has(item.id);
        box.onclick = event => {
          if (event.shiftKey && lastIndex !== null) {
            const [start, end] = [Math.min(lastIndex, idx), Math.max(lastIndex, idx)];
            for (let i = start; i <= end; i++) {
              if (box.checked) selected.add(visible[i].id);
              else selected.delete(visible[i].id);
            }
            render();
          } else {
            if (box.checked) selected.add(item.id);
            else selected.delete(item.id);
          }
          lastIndex = idx;
          update();
        };
        element(label, 'span', item.title);
      });
      update();
    }
    search.oninput = () => { lastIndex = null; render(); };
    moveBtn.onclick = () => {
      const target = destSelect.value === '__new__'
        ? (titleInput.value.trim() || (sourceSite.title + ' · Part 2'))
        : otherCourses.find(c => c.id === destSelect.value);
      if (!target) return;
      modal.close();
      this.run(() => require('./course').splitCourseLectures(this.plugin, room, sourceSite, [...selected], target));
    };
    render();
    modal.open();
    titleInput.focus();
    titleInput.select();
  }

  promptNewClassroom() {
    if (typeof Modal !== 'function' || typeof Setting !== 'function') return;
    const plugin = this.plugin;
    const modal = new class extends Modal {
      onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h3', { text: 'New classroom' });
        let name = '';
        new Setting(contentEl).setName('Classroom name').addText(t => t.setPlaceholder('Topic or book title').onChange(v => { name = v.trim(); }));
        new Setting(contentEl).addButton(b => b.setButtonText('Create classroom').setCta().onClick(async () => {
          if (!name) return new Notice('Enter a classroom name.');
          const id = randomUUID();
          const classroom = normalizeClassroom({
            id, name,
            paperPreset: 'none',
          });
          plugin.store.data.classrooms.push(classroom);
          await plugin.store.save();
          plugin.logActivity?.(`Created classroom "${name}"`);
          this.close();
          await plugin.layout.activateClassroom(id);
        }));
      }
    }(plugin.app);
    modal.open();
  }

  promptRenameMaterialName(room, courseSite = null) {
    if (typeof Modal !== 'function') return;
    const { app, store } = this.plugin;
    const modal = new Modal(app);
    const original = courseSite ? courseSite.title : room.name;
    modal.setTitle(courseSite ? 'Rename course' : 'Rename classroom');
    const form = modal.contentEl.createEl('form');
    const input = form.createEl('input', { attr: { type: 'text', value: original, required: '', 'aria-label': courseSite ? 'Course name' : 'Classroom name' } });
    input.style.cssText = 'width:100%;margin-bottom:12px';
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    actions.createEl('button', { text: 'Save', cls: 'mod-cta', attr: { type: 'submit' } });
    form.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return new Notice(courseSite ? 'Enter a course name.' : 'Enter a classroom name.');
      this.run(async () => {
        if (courseSite) {
          await require('./course').editCourse(this.plugin, room, courseSite, { title: name, original });
          modal.close();
          this.refresh(true);
          return;
        }
        room.name = name;
        await store.save();
        this.plugin.logActivity?.(`Renamed classroom to "${name}"`);
        modal.close();
        this.refresh(true);
      });
    };
    modal.open();
    input.focus();
    input.select();
  }

  openClassroomMenu(event, room, activeRooms = [], doc = globalThis.document) {
    event.preventDefault();
    event.stopPropagation();
    const { store } = this.plugin;
    const menu = new Menu();
    menu.addItem(item => item.setTitle('Rename classroom').setIcon('pencil').onClick(() => this.promptRenameMaterialName(room)));
    menu.addItem(item => item.setTitle('Change icon and color…').setIcon('palette').onClick(() => this.promptClassroomAppearance(room)));
    if (!room.archived) {
      const idx = activeRooms.indexOf(room);
      if (idx > 0) {
        menu.addItem(item => item.setTitle('Move up').setIcon('arrow-up')
          .onClick(() => this.run(() => this.reorderClassroomTo(room.id, activeRooms[idx - 1].id))));
      }
      if (idx >= 0 && idx < activeRooms.length - 1) {
        menu.addItem(item => item.setTitle('Move down').setIcon('arrow-down')
          .onClick(() => this.run(() => this.reorderClassroomTo(room.id, activeRooms[idx + 1].id))));
      }
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle('Paste cover image').setIcon('image-plus').onClick(() => this.run(() =>
      this.pasteClassroomCover(room))));
    if (room.cover) {
      menu.addItem(item => item.setTitle('Remove cover image').setIcon('image-off').onClick(() => this.run(async () => {
        room.cover = null;
        await store.save();
        this.refresh(true);
      })));
    }
    menu.addSeparator();
    menu.addItem(item => item
      .setTitle(room.archived ? 'Restore classroom' : 'Archive classroom')
      .setIcon(room.archived ? 'archive-restore' : 'archive')
      .onClick(() => this.run(() => this.setClassroomArchived(room, !room.archived))));
    if (room.archived) {
      menu.addItem(item => item
        .setTitle('Delete classroom')
        .setIcon('trash-2')
        .onClick(() => this.run(() => this.deleteArchivedClassroom(room, doc))));
    }
    menu.showAtMouseEvent(event);
  }

  pasteCoverEvent(event, room) {
    const file = Array.from(event.clipboardData?.files || []).find(file => file.type.startsWith('image/'));
    this.run(() => this.pasteClassroomCover(room, file));
  }

  async pasteClassroomCover(room, file) {
    const cover = await readClipboardCover(file);
    if (!cover) {
      new Notice('Copy an image to your clipboard first.');
      return;
    }
    room.cover = cover;
    await this.plugin.store.save();
    this.refresh(true);
  }

  promptClassroomAppearance(room) {
    if (typeof Modal !== 'function' || typeof Setting !== 'function') return;
    const { app, store } = this.plugin;
    const current = classroomStyle(room);
    const initialIcon = room.icon;
    const initialTone = room.tone;
    let icon = current.icon;
    let tone = current.tone;
    let saved = false;
    const modal = new Modal(app);
    modal.setTitle('Classroom icon and color');
    modal.modalEl?.addClass?.('sh-appearance-modal');
    const preview = () => {
      room.icon = icon;
      room.tone = tone;
      for (const swatch of modal.contentEl.querySelectorAll('.sh-tone-swatch')) {
        swatch.setAttribute('aria-pressed', String(swatch.dataset.tone === tone));
      }
      this.refresh(true);
    };
    new Setting(modal.contentEl).setName('Icon').addDropdown(drop => {
      for (const [key, label] of ICON_CHOICES) drop.addOption(key, label);
      if (!ICON_CHOICES.some(([key]) => key === icon)) drop.addOption(icon, icon);
      drop.setValue(icon).onChange(val => { icon = val; preview(); });
    });
    const toneSetting = new Setting(modal.contentEl).setName('Color tone');
    const swatches = toneSetting.controlEl.createDiv({ cls: 'sh-tone-swatches', attr: { role: 'group', 'aria-label': 'Color tone' } });
    for (const key of TONES) {
      const label = TONE_LABELS[key] || key;
      const btn = swatches.createEl('button', {
        cls: 'sh-tone-swatch',
        attr: { type: 'button', 'data-tone': key, 'aria-pressed': String(key === tone), title: label },
      });
      btn.createSpan({ cls: 'sh-tone-dot', attr: { 'aria-hidden': 'true' } });
      btn.createSpan({ cls: 'sh-tone-label', text: label });
      btn.onclick = () => { tone = key; preview(); };
    }
    const actions = new Setting(modal.contentEl);
    actions.addButton(btn => btn.setButtonText('Cancel').onClick(() => modal.close()));
    actions.addButton(btn => btn.setButtonText('Save').setCta().onClick(() => this.run(async () => {
      saved = true;
      room.icon = icon;
      room.tone = tone;
      await store.save();
      modal.close();
      this.refresh(true);
    })));
    const prevClose = modal.onClose?.bind(modal);
    modal.onClose = () => {
      prevClose?.();
      if (!saved) {
        room.icon = initialIcon;
        room.tone = initialTone;
        this.refresh(true);
      }
    };
    modal.open();
  }

  async setClassroomArchived(room, archived) {
    const { store, layout } = this.plugin;
    if (archived && store.data.activeClassroomId === room.id) await layout.exitClassroom();
    room.archived = Boolean(archived);
    if (archived && store.data.lastClassroomId === room.id) store.data.lastClassroomId = null;
    await store.save();
    this.plugin.logActivity?.(`${archived ? 'Archived' : 'Restored'} classroom "${room.name}"`);
    this.refresh(true);
  }

  async deleteArchivedClassroom(room, doc = globalThis.document) {
    if (!room?.archived) return;
    const confirmFn = doc?.defaultView?.confirm ?? globalThis.confirm;
    if (confirmFn && !confirmFn(`Remove "${room.name}" from Shakthi? Your vault notes, PDFs, and files are never deleted.`)) return;
    const { store, layout } = this.plugin;
    if (store.data.activeClassroomId === room.id) await layout.exitClassroom();
    const index = store.data.classrooms.indexOf(room);
    if (index >= 0) store.data.classrooms.splice(index, 1);
    if (store.data.lastClassroomId === room.id) store.data.lastClassroomId = null;
    await store.save();
    this.plugin.logActivity?.(`Deleted archived classroom "${room.name}"`);
    this.refresh(true);
  }

  async reorderClassroomTo(fromId, targetId) {
    const { classrooms } = this.plugin.store.data;
    const fromIdx = classrooms.findIndex(r => r.id === fromId);
    const toIdx = classrooms.findIndex(r => r.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const [moved] = classrooms.splice(fromIdx, 1);
    classrooms.splice(toIdx, 0, moved);
    await this.plugin.store.save();
    this.refresh(true);
  }

  async reorderMaterial(classroom, field, fromIdx, toIdx) {
    const list = classroom?.[field];
    if (!Array.isArray(list) || fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    await this.plugin.store.save();
    this.refresh(true);
  }

  promptBookNotePicker(room, book) {
    const { app, layout } = this.plugin;
    const files = app.vault.getMarkdownFiles?.() || app.vault.getFiles?.()?.filter(f => f.extension === 'md') || [];
    const bookFiles = new Set((book.files || []).map(f => f.path));
    const sorted = [
      ...(book.files || []),
      ...files.filter(f => !bookFiles.has(f.path)),
    ];
    const label = book.label || book.name || 'book';
    const newChoice = { isNew: true, label: `New note for "${label}"…` };
    const choices = [newChoice, ...sorted.map(f => ({ file: f, label: f.path }))];
    const explorer = this;
    const picker = new class extends FuzzySuggestModal {
      getItems() { return choices; }
      getItemText(item) { return item.label; }
      onChooseItem(item) {
        if (item.isNew) {
          explorer.promptBookNotes(room, book.value, true);
        } else {
          explorer.run(() => layout.pinNoteToBook(room.id, book, item.file.path));
        }
      }
    }(app);
    picker.setPlaceholder('Choose or create a note for ' + label);
    picker.open();
  }

  promptBookNotes(room, value, chapter, initialTitle = '') {
    const { app, bookNotes } = this.plugin;
    const source = sourceInfo(value);
    const existing = bookNotes.folder(source);
    const modal = new Modal(app);
    modal.setTitle(chapter ? (source.video ? 'Create video note' : 'New note') : 'Create book notes');
    const form = modal.contentEl.createEl('form');
    const field = (label, text) => {
      const row = form.createEl('label');
      row.createDiv({ text: label });
      const input = row.createEl('input', { type: 'text', attr: { required: '', autocomplete: 'off' } });
      input.style.cssText = 'width:100%;margin:4px 0 12px';
      input.value = text;
      return input;
    };
    let folder;
    if (existing) form.createEl('p', { text: existing });
    else {
      folder = field('Book or course folder', source.name);
      const list = form.createEl('datalist');
      list.id = randomUUID();
      folder.setAttribute('list', list.id);
      for (const node of app.vault.getAbstractFileByPath(ROOT)?.children || []) {
        if (node.children) list.createEl('option', { attr: { value: node.name } });
      }
      const hint = form.createEl('p');
      folder.oninput = () => {
        try {
          const path = ROOT + '/' + filename(folder.value);
          const reuse = app.vault.getAbstractFileByPath(path);
          hint.textContent = (reuse ? 'Use existing folder: ' : 'Create folder: ') + path;
        } catch (error) { hint.textContent = error.message; }
      };
      folder.oninput();
    }
    const title = chapter && field(source.video ? 'Video title' : 'Note title', initialTitle);
    const status = form.createDiv({ attr: { role: 'status' } });
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    const save = actions.createEl('button', { text: chapter ? 'Create or open note' : 'Create or open index',
      cls: 'mod-cta', attr: { type: 'submit' } });
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        await bookNotes.open(room, value, folder?.value, chapter ? title.value : null);
        modal.close();
      } catch (error) {
        status.textContent = error.message;
        save.disabled = false;
      }
    };
    modal.open();
    (title || folder).focus();
  }

  editWebsite(room, site, onSaved, courseOnly = false) {
    const { app, store } = this.plugin;
    const { studyUrl, isSameBookOrCourse } = require('./webview');
    const modal = new Modal(app);
    modal.setTitle(courseOnly ? 'Add course' : site ? 'Edit title and URL' : 'Add website or video');
    const form = modal.contentEl.createEl('form', { cls: 'sh-website-form' });
    const titleField = form.createDiv({ cls: 'sh-website-field' });
    titleField.createEl('label', { text: 'Title', attr: { for: 'sh-website-title' } });
    const input = titleField.createEl('input', { type: 'text', attr: { id: 'sh-website-title', 'aria-label': 'Title' } });
    input.style.width = '100%';
    const original = site?.title;
    input.value = original || '';
    const urlField = form.createDiv({ cls: 'sh-website-field' });
    urlField.createEl('label', { text: 'URL', attr: { for: 'sh-website-url' } });
    const address = urlField.createEl('input', { type: 'text', attr: { id: 'sh-website-url', 'aria-label': 'URL', required: '' } });
    address.style.width = '100%';
    const initial = site?.url || '';
    address.value = initial;
    const settings = form.createDiv({ cls: 'sh-website-settings' });
    const course = settings.createEl('label', { cls: 'sh-website-course' });
    const asCourse = course.createEl('input', { type: 'checkbox' });
    course.createSpan({ text: 'Import as a course' });
    const openWith = settings.createDiv({ cls: 'sh-website-open-with' });
    openWith.createEl('label', { text: 'Open with' });
    const browser = openWith.createEl('select', { attr: { 'aria-label': 'Open with' } });
    const auto = browser.createEl('option', { text: 'Default', attr: { value: 'default' } });
    for (const [value, text] of Object.entries(labels)) browser.createEl('option', { attr: { value }, text });
    browser.value = site?.browser || (courseOnly ? 'shakthi' : 'default');
    if (site?.course) address.readOnly = true;
    asCourse.disabled = courseOnly;
    browser.onchange = () => { browser.dataset.chosen = 'true'; };
    asCourse.onchange = () => {
      if (!browser.dataset.chosen) browser.value = asCourse.checked ? 'shakthi' : 'default';
    };
    const updateDefault = () => {
      const url = address.value.trim().replace(/^(?!https?:\/\/)/i, 'https://');
      course.hidden = !!site || (!courseOnly && !require('./course').playlistId(url) && !require('./coursera').courseraSlug(url));
      asCourse.checked = !course.hidden;
      if (!site && !courseOnly && !browser.dataset.chosen) browser.value = asCourse.checked ? 'shakthi' : 'default';
      auto.textContent = `Default (${labels[browserFor({ url }, store.data)]})`;
    };
    updateDefault();
    const status = form.createDiv({ attr: { role: 'status' } });
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    const save = actions.createEl('button', { text: site ? 'Save' : courseOnly ? 'Add course' : 'Add to classroom', attr: { type: 'submit' }, cls: 'mod-cta' });
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const raw = address.value.trim();
      const changed = raw !== initial;
      const page = studyUrl(/^[a-z][\w+.-]*:/i.test(raw) ? raw : 'https://' + raw);
      if (!page && (changed || !site)) {
        status.textContent = 'Enter a valid HTTP or HTTPS study link, not a sign-in URL.';
        return;
      }
      const title = input.value.trim() || page?.hostname || initial;
      save.disabled = true;
      try {
        if (store.getClassroom(room.id) !== room || (site && (!room.websites.includes(site) || site.title !== original ||
            (changed && site.url !== initial)))) {
          throw new Error('This item changed. Reopen the editor.');
        }
        if (!site && asCourse.checked) {
          status.textContent = 'Reading course outline…';
          await require('./course').importCourse(this.plugin, room, page.href, input.value.trim(), browser.value);
          this.page = null;
          this.refresh(true);
          modal.close();
          onSaved?.();
          return;
        }
        if (changed && room.websites.some(other => other !== site && isSameBookOrCourse(other.startUrl || other.url, page.href))) {
          throw new Error('Already in this classroom.');
        }
        const entry = site || { id: randomUUID() };
        const before = { ...entry };
        entry.title = title;
        entry.browser = browser.value;
        if (changed) {
          delete entry.resumeUrl;
          if (!site || !isSameBookOrCourse(before.startUrl || before.url, page.href)) {
            Object.assign(entry, { scrollState: null, maxScrollState: null, videoTime: 0, chapterProgress: {}, progressChapter: null });
          }
          entry.url = entry.startUrl = page.href;
        }
        if (!site) room.websites.push(entry);
        try { await store.save(); }
        catch (error) {
          if (!site) room.websites = room.websites.filter(item => item !== entry);
          else {
            for (const key of Object.keys(entry)) if (!Object.hasOwn(before, key)) delete entry[key];
            Object.assign(entry, before);
          }
          throw error;
        }
        this.page = null;
        this.refresh(true);
        modal.close();
        onSaved?.();
        if (site && (changed || browserFor(before, store.data) !== browserFor(entry, store.data))) {
          this.run(() => this.plugin.webviewManager.reopenBookmark(room, site, changed));
        }
      } catch (error) {
        status.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    address.oninput = () => { status.textContent = ''; updateDefault(); };
    modal.open();
    input.focus();
    input.select();
  }

  promptAddWebsite(classroomId) {
    const room = this.plugin.store.getClassroom(classroomId);
    if (room) this.editWebsite(room);
  }

  async addFileToClassroom(file, classroom) {
    const key = classifyVaultItem(file);
    if (!key || !classroom) return;
    const path = file.path;
    if (classroom[key].includes(path)) {
      if (isDone(classroom, path)) return this.changeMaterial(classroom, key, path, 'restore');
      new Notice(`Already in ${classroom.name}`);
      return;
    }
    classroom[key].push(path);
    try {
      await this.plugin.store.save();
    } catch (error) {
      classroom[key] = classroom[key].filter(item => item !== path);
      throw error;
    }
    const message = `Added "${path.split('/').pop()}" to classroom "${classroom.name}"`;
    this.plugin.logActivity?.(message);
    new Notice(message);
    this.refresh(true);
  }

  addFileMenu(menu, file) {
    const key = classifyVaultItem(file);
    if (!key) return;
    const { store } = this.plugin;
    const shortName = file.path.split('/').pop() || file.path;
    const toggleInClassroom = id => this.run(async () => {
      const classroom = store.getClassroom(id);
      if (!classroom) return;
      const exists = classroom[key].includes(file.path);
      if (exists) {
        await this.changeMaterial(classroom, key, file.path, 'remove');
        new Notice(`Removed "${shortName}" from classroom "${classroom.name}"`);
      } else {
        return this.addFileToClassroom(file, classroom);
      }
      this.refresh(true);
    });

    const active = store.getClassroom(store.data.activeClassroomId);
    if (active) {
      const alreadyInActive = active[key].includes(file.path);
      menu.addItem(item => {
        item.setTitle(alreadyInActive
          ? `Remove from current classroom (${active.name})`
          : `Add to current classroom (${active.name})`);
        item.setIcon?.('shakthi-trident');
        item.onClick(() => toggleInClassroom(active.id));
      });
    }
    if (store.data.classrooms.length) {
      menu.addItem(item => {
        item.setTitle('Add to classroom...');
        item.setIcon?.('shakthi-trident');
        if (typeof item.setSubmenu === 'function') {
          const sub = item.setSubmenu();
          for (const classroom of store.data.classrooms) {
            sub.addItem(entry => entry
              .setTitle(classroom.name)
              .setChecked(classroom[key].includes(file.path))
              .onClick(() => toggleInClassroom(classroom.id)));
          }
        } else {
          item.onClick(event => {
            const picker = new Menu();
            for (const classroom of store.data.classrooms) {
              picker.addItem(entry => entry
                .setTitle(classroom.name)
                .setChecked(classroom[key].includes(file.path))
                .onClick(() => toggleInClassroom(classroom.id)));
            }
            if (event) picker.showAtMouseEvent(event);
            else picker.showAtPosition({ x: 20, y: 20 });
          });
        }
      });
    }
  }
}

module.exports = { ExplorerManager, TRIDENT_SVG_INNER };
