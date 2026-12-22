const { renderCalendar } = require('./calendar');
const { browserFor, labels } = require('./browser');
const { ROOT, sourceInfo, filename } = require('./book-notes');
const { renderBookBranch } = require('./book-branch');
const { fields, isDone, activeMaterials, editMaterial, excluded } = require('./materials');
const { Menu, Notice, Modal, Setting, setIcon, FuzzySuggestModal } = require('obsidian');
const { normalizeClassroom } = require('./store');
const { classroomStyle, readClipboardCover, TONES, TONE_LABELS, ICON_CHOICES } = require('./classroom-style');
const { randomUUID } = require('node:crypto');

// 100x100 viewBox SVG inner content for Obsidian addIcon('shakthi-trident', ...)
const TRIDENT_SVG_INNER = `<g fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
  <line x1="50" y1="10" x2="50" y2="92"/>
  <polyline points="41,22 50,8 59,22"/>
  <path d="M22,22 C20,44 33,54 50,54 C67,54 80,44 78,22"/>
  <polyline points="15,31 22,19 30,29"/>
  <polyline points="70,29 78,19 85,31"/>
  <line x1="36" y1="68" x2="64" y2="68"/>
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

function collectFolderFiles(vault, folderPath) {
  const folder = vault?.getAbstractFileByPath?.(folderPath);
  const results = [];
  const visit = node => {
    if (!node) return;
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    } else if (node.path) {
      results.push(node);
    }
  };
  visit(folder);
  return results.sort((a, b) => a.path.localeCompare(b.path));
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
    if (classroom?.id !== this.previousId) {
      if (classroom) this.hidden = false;
      this.peekAllFiles = false;
      this.page = null;
      this.selectedDate = null;
      this.openFolders.clear();
      this.expandedBooks.clear();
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
        classroom?.id, Boolean(classroom?.manualLayout), this.peekAllFiles, classroom?.paperPreset, classroom?.paperOverlayOnReader,
        classroom?.websites.map(({ id, title, url, videoTime, browser }) => [id, title, url, videoTime, browser]),
        classroom?.pdfPaths, classroom?.pdfStates, classroom?.canvasPaths, classroom?.notePaths, classroom?.folderPaths,
        classroom?.doneMaterials, classroom?.removedMaterials, [...this.openFolders],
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
    const previous = panel.contains(panel.ownerDocument.activeElement) && panel.ownerDocument.activeElement;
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
    const shortcut = (key, icon, label, handler) => {
      const button = action(shortcuts, key, icon, '', handler);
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
    const tools = shortcut('tools', 'sliders-horizontal', 'Tools');
    this.renderTools(panel, tools, classroom, action);
    if (classroom) {
      const saveBtn = shortcut('save-layout', 'save', 'Save layout', async () => {
        saveBtn.disabled = true;
        try {
          await layout.saveLayout(classroom.id);
          new Notice('Saved layout for ' + classroom.name);
        } finally {
          saveBtn.disabled = false;
        }
      });
    }
    shortcut('new', 'plus', 'New classroom', () => this.promptNewClassroom());
    shortcut('exit', classroom ? 'log-out' : 'x', classroom ? 'Exit classroom' : 'Close Shakthi', () => this.exitShakthi());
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
            if (!this.draggedRoomId || this.draggedRoomId === room.id) return;
            event.preventDefault();
            choice.addClass('sh-drag-over');
          };
          choice.ondragleave = () => choice.removeClass?.('sh-drag-over');
          choice.ondrop = event => {
            event.preventDefault();
            choice.removeClass?.('sh-drag-over');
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
          this.run(() => this.pasteClassroomCover(room));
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
      this.run(() => this.pasteClassroomCover(classroom));
    };
    setIcon(picker.createSpan({ cls: 'sh-arrow' }), 'chevron-down');

    if (activity) {
      renderCalendar(panel.createDiv({ cls: 'sh-calendar' }), this, classroom);
    } else if (this.page === 'add') {
      action(panel, 'back', 'arrow-left', 'Back to classroom', () => show(null));
      action(panel, 'link', 'globe', 'Website or video', () => this.promptAddWebsite(classroom.id));
      action(panel, 'file', 'folder-open', 'Note, PDF, canvas or folder', () => this.pickMaterial(classroom.id));
    } else if (this.page) {
      panel.createDiv({ text: 'Right-click a file or folder below to add it to this classroom.' });
    } else {
      this.renderLibrary(panel, classroom, action, show);
      tracker.renderStudyBar(panel, classroom);
    }
    const controls = [...panel.querySelectorAll('[data-shakthi-control]')];
    if (focusKey) (controls.find(el => el.dataset.shakthiControl === focusKey) ??
      controls.find(el => el.dataset.shakthiControl === (this.page ? 'back' : 'add')))?.focus();
  }

  renderTools(panel, trigger, classroom, action) {
    const menu = panel.createDiv({ cls: 'sh-tools', attr: { popover: 'auto', role: 'group', 'aria-label': 'Tools' } });
    trigger.type = 'button';
    trigger.popoverTargetElement = menu;
    menu.addEventListener('beforetoggle', event => {
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (!open) return;
      const { clientWidth, clientHeight } = panel.ownerDocument.documentElement;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(236, clientWidth - 16);
      const below = clientHeight - rect.bottom - 12;
      const above = rect.top - 12;
      Object.assign(menu.style, {
        width: width + 'px',
        left: Math.max(8, Math.min(rect.left, clientWidth - width - 8)) + 'px',
        top: below >= above ? (rect.bottom + 4) + 'px' : 'auto',
        bottom: below >= above ? 'auto' : (clientHeight - rect.top + 4) + 'px',
        maxHeight: Math.max(above, below) + 'px',
      });
    });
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
    if (!classroom) return logs();
    item('font', 'type', 'Note font · ' + (classroom.noteFont || 'Vault'), () =>
      require('./study-options').fontOptions(this, classroom));
    const save = item('save-layout', 'save', 'Save layout', async () => {
      save.disabled = true;
      try {
        await layout.saveLayout(classroom.id);
        new Notice('Saved layout for ' + classroom.name);
      } finally {
        save.disabled = false;
      }
    });
    const restore = item('restore-layout', 'history', 'Restore saved layout', async () => {
      await layout.restoreLayout(classroom.id);
      new Notice('Restored layout for ' + classroom.name);
    });
    restore.disabled = !classroom.manualLayout;
    if (restore.disabled) restore.title = 'Save a layout first.';
    item('reset', 'columns-2', 'Reset split layout', () => layout.activateClassroom(classroom.id, { reset: true }));
    logs();
  }

  renderLibrary(panel, classroom, action, show) {
    const { store, layout, app } = this.plugin;
    const { websites, pdfPaths, notePaths, canvasPaths, folderPaths } = activeMaterials(classroom);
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
      return;
    }
    const list = panel.createDiv({ cls: 'sh-list' });
    const group = (title, count) => {
      if (!count && title !== 'Done') return;
      const section = list.createEl('details');
      section.open = !this.closedGroups.has(title);
      const summary = section.createEl('summary', { text: title });
      prependIcon(summary, 'chevron-right');
      summary.createEl('small', { text: String(count) });
      section.ontoggle = () => {
        if (section.isConnected) this.closedGroups[section.open ? 'delete' : 'add'](title);
      };
      return section;
    };
    panel.dataset.bookPrefix ||= `sh-book-${randomUUID()}`;
    let branchNumber = 0;
    const row = (parent, icon, title, meta, open, field, value) => {
      const wrap = parent.createDiv({ cls: 'sh-material' });
      const button = wrap.createEl('button', { cls: 'sh-row' });
      button.dataset.kind = icon;
      prependIcon(button, icon);
      const text = button.createSpan();
      text.createSpan({ text: title });
      text.createEl('small', { text: meta });
      if (field === 'folderPaths') setIcon(button.createSpan({ cls: 'sh-arrow' }), 'chevron-right');
      if (icon === 'notebook-pen' || icon === 'panels-top-left') {
        button.title = 'Open in notes tab · ' + (process.platform === 'darwin' ? '⌘' : 'Ctrl') + '-click to compare';
      }
      button.onclick = event => this.run(() => open(event));
      if (!field && icon !== 'book-open') return button;
      const notes = this.plugin.bookNotes;
      const source = icon === 'book-open' || (field === 'websites' && URL.canParse(value.startUrl || value.url))
        ? sourceInfo(value) : null;
      const getFolder = () => notes.folder(source);
      const openIndex = () => getFolder() ? this.run(() => notes.open(classroom, value))
        : this.promptBookNotes(classroom, value, false);
      const addNote = () => this.promptBookNotes(classroom, value, true);
      if (source) {
        renderBookBranch(wrap, {
          title, key: field === 'websites' ? value.id || value.url : value,
          id: `${panel.dataset.bookPrefix}-${branchNumber++}`, expanded: this.expandedBooks,
          icon: setIcon, getFolder, chapters: folder => notes.chapters(folder),
          openIndex, addNote, video: source.video,
          openNote: (path, event) => this.run(() => layout.openNoteOrCanvasInLeftPane(path, {
            compare: process.platform === 'darwin' ? event.metaKey : event.ctrlKey,
          })),
        });
      }
      const more = wrap.createEl('button', { cls: 'sh-more', attr: {
        'aria-label': 'Actions for ' + title, 'aria-haspopup': 'menu', title: 'Material actions',
      } });
      setIcon(more, 'ellipsis');
      more.onclick = button.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        const menu = new Menu();
        const completed = isDone(classroom, value);
        const apply = (op, target) => this.run(() => this.changeMaterial(classroom, field, value, op, target));
        const add = (label, icon, handler) => menu.addItem(item =>
          item.setTitle(label).setIcon(icon).onClick(handler));
        if (source) {
          add(getFolder() ? 'Open notes index' : 'Create book notes…', 'book-open-text', openIndex);
          add(source.video ? 'Create video note…' : 'Create chapter note…', 'file-plus', addNote);
          if (field) menu.addSeparator();
        }
        if (!field) return menu.showAtMouseEvent(event);
        if (field === 'websites') {
          add('Edit title and URL…', 'pencil', () => this.editWebsite(classroom, value));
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
            const picker = new class extends FuzzySuggestModal {
              getItems() { return store.data.classrooms.filter(r => r.id !== classroom.id); }
              getItemText(room) { return room.name; }
              onChooseItem(room) { apply(op, room); }
            }(app);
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
    const reading = group('Reading and video', websites.length + pdfPaths.length);
    const websiteRow = (parent, site) => {
      const video = isVideoWebsite(site);
      let host = '';
      try { host = new URL(site.url).hostname; } catch {}
      row(parent, video ? 'circle-play' : 'globe', site.title || site.url,
        video ? 'Video · ' + formatSec(site.videoTime) : 'Website · ' + host,
        () => layout.openWebsiteOrPdfInRightPane({ ...site, kind: 'web' }), 'websites', site);
    };
    for (const site of websites) websiteRow(reading, site);
    const fileRow = (parent, path, field, folder = '') => {
      const pdf = /\.pdf$/i.test(path);
      const canvas = /\.canvas$/i.test(path);
      const state = classroom.pdfStates[path];
      const name = (folder ? path.slice(folder.length + 1) : path.split('/').pop())
        .replace(/\.(md|pdf|canvas)$/i, '').replaceAll('_', ' ');
      row(parent, pdf ? 'book-open' : canvas ? 'panels-top-left' : 'notebook-pen', name,
        pdf ? 'PDF' + (state?.page ? ' · Page ' + state.page : '') : canvas ? 'Canvas' : 'Note',
        event => pdf ? layout.openWebsiteOrPdfInRightPane({ ...state, kind: 'pdf', file: path })
          : layout.openNoteOrCanvasInLeftPane(path, {
            compare: process.platform === 'darwin' ? event.metaKey : event.ctrlKey,
          }), field, path);
    };
    for (const path of pdfPaths) fileRow(reading, path, 'pdfPaths');
    const writing = group('Notes and canvases', notePaths.length + canvasPaths.length);
    for (const path of notePaths) fileRow(writing, path, 'notePaths');
    for (const path of canvasPaths) fileRow(writing, path, 'canvasPaths');
    const folders = group('Folders', folderPaths.length);
    const folderRow = (parent, path) => {
      const expanded = this.openFolders.has(path);
      const folder = row(parent, 'folder', path.split('/').pop(), 'Folder', () => {
        this.openFolders[expanded ? 'delete' : 'add'](path);
        this.refresh(true);
      }, 'folderPaths', path);
      folder.dataset.shakthiControl = 'folder-' + path;
      folder.setAttribute('aria-expanded', String(expanded));
      if (expanded) {
        const expandedDone = isDone(classroom, path);
        const children = parent.createDiv({ cls: 'sh-children' });
        for (const file of collectFolderFiles(app.vault, path)) {
          if (!expandedDone && excluded(classroom, file.path)) continue;
          fileRow(children, file.path, null, path);
        }
        if (!children.childElementCount) children.createSpan({ text: 'No files here' });
      }
    };
    for (const path of folderPaths) folderRow(folders, path);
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
        remove: 'Removed from classroom', move: 'Moved to ' + target?.name,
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
    const explorer = this;
    new class extends FuzzySuggestModal {
      getItems() {
        return app.vault.getAllLoadedFiles().filter(file => {
          const key = classifyVaultItem(file);
          return key && (file.children || /\.(md|pdf|canvas)$/i.test(file.path)) &&
            !store.getClassroom(id)?.[key].includes(file.path);
        });
      }
      getItemText(file) { return file.path; }
      onChooseItem(file) {
        explorer.run(async () => {
          const paths = store.getClassroom(id)?.[classifyVaultItem(file)];
          if (!paths || paths.includes(file.path)) return;
          paths.push(file.path);
          await store.save();
          explorer.page = null;
          explorer.refresh(true);
        });
      }
    }(app).open();
  }

  refreshActivity() {
    if (this.page !== 'activity' || this.plugin.unloading) return;
    const room = this.plugin.getActiveClassroom();
    for (const { panel } of this.views.values()) {
      const root = panel.querySelector('.sh-calendar');
      if (root && room) renderCalendar(root, this, room);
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

  promptNewClassroom() {
    if (typeof Modal !== 'function' || typeof Setting !== 'function') return;
    const plugin = this.plugin;
    const modal = new class extends Modal {
      onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h3', { text: 'New classroom' });
        let name = '';
        let goal = '';
        new Setting(contentEl).setName('Classroom name').addText(t => t.setPlaceholder('Topic or book title').onChange(v => { name = v.trim(); }));
        new Setting(contentEl).setName('Daily study goal (optional)').addText(t => t.setPlaceholder('Watch Lecture 2 and summarize').onChange(v => { goal = v.trim(); }));
        new Setting(contentEl).addButton(b => b.setButtonText('Create classroom').setCta().onClick(async () => {
          if (!name) return new Notice('Enter a classroom name.');
          const id = randomUUID();
          const classroom = normalizeClassroom({
            id, name,
            paperPreset: 'none',
            dailyGoal: { text: goal, targetMinutes: 45, completedDate: null },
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

  promptRenameClassroom(room) {
    if (typeof Modal !== 'function') return;
    const { app, store } = this.plugin;
    const modal = new Modal(app);
    modal.setTitle('Rename classroom');
    const form = modal.contentEl.createEl('form');
    const input = form.createEl('input', { attr: { type: 'text', value: room.name, 'aria-label': 'Classroom name' } });
    input.style.cssText = 'width:100%;margin-bottom:12px';
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    actions.createEl('button', { text: 'Save', cls: 'mod-cta', attr: { type: 'submit' } });
    form.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return new Notice('Enter a classroom name.');
      this.run(async () => {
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
    menu.addItem(item => item.setTitle('Rename classroom').setIcon('pencil').onClick(() => this.promptRenameClassroom(room)));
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

  async pasteClassroomCover(room) {
    const cover = readClipboardCover();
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
    let icon = current.icon;
    let tone = current.tone;
    const modal = new Modal(app);
    modal.setTitle('Classroom icon and color');
    new Setting(modal.contentEl).setName('Icon').addDropdown(drop => {
      for (const [key, label] of ICON_CHOICES) drop.addOption(key, label);
      if (!ICON_CHOICES.some(([key]) => key === icon)) drop.addOption(icon, icon);
      drop.setValue(icon).onChange(val => { icon = val; });
    });
    new Setting(modal.contentEl).setName('Color tone').addDropdown(drop => {
      for (const key of TONES) drop.addOption(key, TONE_LABELS[key] || key);
      drop.setValue(tone).onChange(val => { tone = val; });
    });
    new Setting(modal.contentEl).addButton(btn => btn.setButtonText('Save').setCta().onClick(() => this.run(async () => {
      room.icon = icon;
      room.tone = tone;
      await store.save();
      modal.close();
      this.refresh(true);
    })));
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

  promptBookNotes(room, value, chapter, initialTitle = '') {
    const { app, bookNotes } = this.plugin;
    const source = sourceInfo(value);
    const existing = bookNotes.folder(source);
    const modal = new Modal(app);
    modal.setTitle(chapter ? (source.video ? 'Create video note' : 'Create chapter note') : 'Create book notes');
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
    const title = chapter && field(source.video ? 'Video title' : 'Chapter title', initialTitle);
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

  editWebsite(room, site, onSaved) {
    const { app, store } = this.plugin;
    const { studyUrl, isSameBookOrCourse } = require('./webview');
    const modal = new Modal(app);
    modal.setTitle(site ? 'Edit title and URL' : 'Add website or video');
    const form = modal.contentEl.createEl('form');
    form.createDiv({ text: 'Title' });
    const input = form.createEl('input', { type: 'text', attr: { 'aria-label': 'Title' } });
    input.style.width = '100%';
    const original = site?.title;
    input.value = original || '';
    form.createDiv({ text: 'URL' });
    const address = form.createEl('input', { type: 'text', attr: { 'aria-label': 'URL', required: '' } });
    address.style.width = '100%';
    const initial = site?.url || '';
    address.value = initial;
    form.createDiv({ text: 'Open with' });
    const browser = form.createEl('select', { attr: { 'aria-label': 'Open with' } });
    const auto = browser.createEl('option', { text: 'Default', attr: { value: 'default' } });
    for (const [value, text] of Object.entries(labels)) browser.createEl('option', { attr: { value }, text });
    browser.value = site?.browser || 'default';
    const updateDefault = () => {
      const url = address.value.trim().replace(/^(?!https?:\/\/)/i, 'https://');
      auto.textContent = `Default (${labels[browserFor({ url }, store.data)]})`;
    };
    updateDefault();
    const status = form.createDiv({ attr: { role: 'status' } });
    const actions = form.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
    const save = actions.createEl('button', { text: site ? 'Save' : 'Add to classroom', attr: { type: 'submit' }, cls: 'mod-cta' });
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
