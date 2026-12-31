const { activeMaterials, excluded } = require('./materials');
const { parseTimestampFromUrl } = require('./memory');
const { VIEW_TYPE_SHAKTHI_WEB, isSameBookOrCourse, sameReaderResource, studyUrl } = require('./webview');
const { browserFor } = require('./browser');

const LEFT_CLASS = 'shakthi-left-pane';
const RIGHT_CLASS = 'shakthi-reader-pane';
const CAPTURE_INTERVAL_MS = 15000;
const SAVE_DELAY_MS = 350;

function openStudyFile(leaf, file) {
  if (!/\.md$/i.test(file.path)) return leaf.openFile(file);
  return leaf.openFile(file, { state: { mode: 'preview', source: false } });
}

function getState(leaf) {
  return leaf.getViewState?.() ?? {
    type: leaf.view?.getViewType?.(),
    state: leaf.view?.getState?.(),
  };
}

function filePath(leaf, state) {
  return state?.file ?? leaf.view?.file?.path;
}

function isLeftFile(path) {
  return /\.(md|canvas)$/i.test(path ?? '');
}

function isPdfFile(path) {
  return /\.pdf$/i.test(path ?? '');
}

function leftPath(leaf, info = getState(leaf)) {
  const path = filePath(leaf, info.state);
  return isLeftFile(path) && ['markdown', 'canvas'].includes(info.type) ? path : null;
}

function webState(state) {
  if (!state || typeof state.url !== 'string' || !/^https?:\/\//i.test(state.url)) return null;
  const { id, url, title, startUrl, scrollState, maxScrollState, videoTime } = state;
  return { kind: 'web', id, url, title, startUrl, scrollState, maxScrollState, videoTime,
    browser: state.browser, resumeUrl: state.resumeUrl };
}

function layoutSignature(layout) {
  if (!layout || typeof layout !== 'object') return 'null';
  const { updatedAt, ...rest } = layout;
  return JSON.stringify(rest);
}

function selectedLeaf(group) {
  return group?.children?.[group.currentTab ?? 0] ?? null;
}

class LayoutManager {
  constructor(plugin) {
    this.plugin = plugin;
    this.workspace = plugin.app.workspace;
    this.queue = Promise.resolve();
    this.inheritedTabs = new WeakMap();
    this.groups = { left: null, right: null };
  }

  start() {
    if (this.running) return;
    this.running = true;
    const { plugin, workspace } = this;
    plugin.registerEvent(workspace.on('layout-change', () => this.scheduleSave()));
    plugin.registerEvent(workspace.on('active-leaf-change', leaf => {
      if (leaf && (leaf.parent === this.groups.left || this.activeClassroom()?.savedLayout?.mode === 'normal') &&
          getState(leaf).type === 'markdown') this.lastMarkdown = leaf;
      this.scheduleSave();
    }));
    plugin.registerEvent(plugin.app.vault.on('create', file => {
      if (!this.activeClassroom() || !this.workspace.layoutReady || !this.isUntitledRoot(file)) return;
      const classroomId = this.activeClassroom().id;
      this.enqueue(() => this.moveNewNote(file, classroomId)).catch(error => this.report(error));
    }));
    this.interval = setInterval(() => this.scheduleSave(), CAPTURE_INTERVAL_MS);
  }

  stop() {
    this.running = false;
    clearInterval(this.interval);
    clearTimeout(this.saveTimer);
    this.clearGroupRoles();
  }

  activeClassroom() {
    const { store } = this.plugin;
    return store.getClassroom(store.data.activeClassroomId);
  }

  enqueue(action) {
    const run = this.queue.then(() => this.plugin.unloading ? undefined : action());
    this.queue = run.catch(() => {});
    return run;
  }

  report(error) {
    console.warn('[Shakthi] Could not update the classroom layout', error);
  }

  scheduleSave() {
    if (!this.running || !this.activeClassroom()) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.enqueue(async () => {
        const classroom = this.activeClassroom();
        if (this.running && classroom) this.arrange(classroom);
        if (this.running && classroom && await this.snapshot(classroom) && this.activeClassroom() === classroom) {
          await this.plugin.store.save();
        }
      }).catch(error => this.report(error));
    }, SAVE_DELAY_MS);
  }

  saveLayout(classroomId) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      if (!room || room.id !== classroomId) throw new Error('Reopen the classroom before saving.');
      const layout = await this.captureClassroomLayout(room);
      if (this.activeClassroom() !== room) throw new Error('Classroom changed. Please save again.');
      if (!layout.leftFiles.length && !layout.rightItems.length) {
        throw new Error('Open a note, canvas, website or PDF before saving a layout.');
      }
      const previous = room.manualLayout;
      const prevBook = room.activeBookKey ? structuredClone(room.bookLayouts?.[room.activeBookKey]) : undefined;
      const stamped = { ...layout, updatedAt: Date.now() };
      room.manualLayout = structuredClone(stamped);
      if (room.activeBookKey) {
        const entry = (room.bookLayouts ||= {})[room.activeBookKey] ||= {};
        entry.manualLayout = structuredClone(stamped);
        entry.savedLayout = structuredClone(stamped);
        if (stamped.mode === 'normal') entry.normalLayout = structuredClone(stamped);
        if (stamped.activeLeftFile) entry.pinnedNote = stamped.activeLeftFile;
      }
      try {
        await this.plugin.store.save();
      } catch (error) {
        room.manualLayout = previous;
        if (room.activeBookKey) {
          if (prevBook) room.bookLayouts[room.activeBookKey] = prevBook;
          else delete room.bookLayouts?.[room.activeBookKey];
        }
        throw error;
      }
      this.plugin.explorer?.refresh(true);
      this.plugin.logActivity?.('Saved layout for ' + room.name);
    });
  }

  saveBookLayout(classroomId, bookKey = this.activeClassroom()?.activeBookKey) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      if (!room || room.id !== classroomId || !bookKey) throw new Error('Select a book before saving its view.');
      const layout = await this.captureClassroomLayout(room);
      if (this.activeClassroom() !== room) throw new Error('Classroom changed. Please save again.');
      if (!layout.leftFiles.length && !layout.rightItems.length) {
        throw new Error('Open a note, canvas, website or PDF before saving a view.');
      }
      const stamped = { ...layout, updatedAt: Date.now() };
      const prevBook = structuredClone(room.bookLayouts?.[bookKey]);
      const prevActive = room.activeBookKey;
      const entry = (room.bookLayouts ||= {})[bookKey] ||= {};
      entry.manualLayout = structuredClone(stamped);
      entry.savedLayout = structuredClone(stamped);
      if (stamped.mode === 'normal') entry.normalLayout = structuredClone(stamped);
      if (stamped.activeLeftFile) entry.pinnedNote = stamped.activeLeftFile;
      room.activeBookKey = bookKey;
      try {
        await this.plugin.store.save();
      } catch (error) {
        if (prevBook) room.bookLayouts[bookKey] = prevBook;
        else delete room.bookLayouts[bookKey];
        room.activeBookKey = prevActive;
        throw error;
      }
      this.plugin.explorer?.refresh(true);
      this.plugin.logActivity?.('Saved book view for ' + bookKey);
    });
  }

  restoreBookLayout(classroomId, bookKey = this.activeClassroom()?.activeBookKey) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      const entry = room?.bookLayouts?.[bookKey];
      if (!room || room.id !== classroomId || !entry?.manualLayout) {
        throw new Error('No saved view for this book.');
      }
      await this.snapshot(room);
      if (this.activeClassroom() !== room) throw new Error('Classroom changed. Please try again.');
      room.activeBookKey = bookKey;
      await this.applyClassroomLayout(room, { manual: true, bookKey, bookManual: true });
      await this.snapshot(room);
      await this.plugin.store.save();
      this.plugin.explorer?.refresh(true);
      this.plugin.logActivity?.('Restored saved book view for ' + bookKey);
    });
  }

  pinNoteToBook(classroomId, book, notePath) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      const bookKey = typeof book === 'string' ? book : book?.key;
      if (!room || room.id !== classroomId || !bookKey || !isLeftFile(notePath)) return;
      const file = this.plugin.app.vault.getAbstractFileByPath(notePath);
      if (!file) throw new Error('Note is no longer available.');
      const entry = (room.bookLayouts ||= {})[bookKey] ||= {};
      entry.pinnedNote = notePath;
      if (room.activeBookKey === bookKey && (this.group('left') || this.group('right'))) {
        await this.openRouted('left', leaf => leftPath(leaf) === notePath, leaf => openStudyFile(leaf, file));
        await this.snapshot(room);
        await this.plugin.store.save();
        this.plugin.explorer?.refresh(true);
        return;
      }
      await this._activateBookInQueue(room, book);
    });
  }

  activateBook(classroomId, book, options = {}) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      if (!room || room.id !== classroomId || !book) return;
      await this._activateBookInQueue(room, book, options);
    });
  }

  async _activateBookInQueue(room, book, options = {}) {
    clearTimeout(this.saveTimer);
    await this.snapshot(room);
    if (this.activeClassroom() !== room) return;
    const bookKey = typeof book === 'string' ? book : book.key;
    room.activeBookKey = bookKey;
    await this.applyClassroomLayout(room, { ...options, book, bookKey });
    if (this.plugin.unloading) return;
    await this.snapshot(room);
    await this.plugin.store.save();
    this.plugin.explorer?.refresh(true);
  }

  restoreLayout(classroomId) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      if (!room?.manualLayout || room.id !== classroomId) throw new Error('No saved layout for this classroom.');
      await this.snapshot(room);
      if (this.activeClassroom() !== room) throw new Error('Classroom changed. Please try again.');
      await this.applyClassroomLayout(room, { manual: true });
      await this.snapshot(room);
      await this.plugin.store.save();
      this.plugin.explorer?.refresh(true);
      this.plugin.logActivity?.('Restored saved layout for ' + room.name);
    });
  }


  toggleLayout(mode, classroomId) {
    return this.enqueue(async () => {
      const room = this.activeClassroom();
      if (!room || (classroomId && room.id !== classroomId) || (mode && mode === room.savedLayout?.mode)) return;
      await this.snapshot(room);
      if (room !== this.activeClassroom()) return;
      const saved = room.savedLayout;
      const next = mode || (saved.mode === 'full' ? 'split' : 'full');
      const bookNormal = room.activeBookKey && room.bookLayouts?.[room.activeBookKey]?.normalLayout?.tree;
      if (next === 'normal' && (bookNormal || room.normalLayout?.tree)) {
        await this.applyClassroomLayout(room, { normal: true, ...(bookNormal && { bookKey: room.activeBookKey }) });
      } else {
        room.savedLayout = { ...saved, mode: next };
        this.arrange(room, true);
      }
      await this.snapshot(room);
      await this.plugin.store.save();
      this.plugin.explorer?.refresh(true);
    });
  }

  // Move the existing leaf so its editor, reader position and navigation history survive.
  moveTab(leaf, target) {
    const source = leaf.parent;
    if (source === target) return;
    if (!source?.removeChild || !target?.insertChild) throw new Error('Cannot move this Obsidian tab');
    source.removeChild(leaf);
    target.insertChild(target.children.length, leaf);
  }

  arrange(room, switching = false) {
    if (room.savedLayout?.mode === 'normal') {
      const leaves = this.rootLeaves();
      for (const role of ['left', 'right']) {
        const active = this.workspace.activeLeaf;
        const leaf = leaves.includes(active) && this.isRole(active, role) ? active :
          leaves.find(tab => this.isRole(tab, role));
        if (this.groups[role] !== leaf?.parent) this.setGroup(role, leaf?.parent || null);
      }
      return;
    }
    const leaves = this.rootLeaves();
    if (!leaves.length) return;
    const saved = room.savedLayout || {};
    const full = saved.mode === 'full';
    const active = this.workspace.activeLeaf;
    const root = this.workspace.rootSplit;
    const reader = leaf => this.isRole(leaf, 'right');
    const notes = leaves.filter(l => leftPath(l));
    const readers = leaves.filter(reader);
    const groupOf = leaf => leaf?.parent === root ? null : leaf?.parent;
    let right = groupOf(readers[0]);
    let left = groupOf(notes[0]);
    const anchor = right || left || groupOf(leaves[0]);
    if (!anchor) return;
    const selected = [selectedLeaf(left), selectedLeaf(right)];
    const oldCount = new Set(leaves.map(l => l.parent)).size;
    let placeholder;
    if (full) {
      left = right = anchor;
    } else {
      if (left === right && right) left = null;
      if (right && !left && (notes.length || switching)) {
        placeholder = this.workspace.createLeafBySplit(right.children[0], 'vertical', true);
        left = placeholder.parent;
      } else if (left && !right && switching) {
        placeholder = this.workspace.createLeafBySplit(left.children[0], 'vertical');
        right = placeholder.parent;
      }
      if (!left && this.group('left') !== right) left = this.group('left');
      if (!right && this.group('right') !== left) right = this.group('right');
    }
    const targets = new Set([left, right].filter(Boolean));
    let moved = false;
    for (const leaf of leaves) {
      const target = reader(leaf) ? right : leftPath(leaf) ? left :
        targets.has(leaf.parent) ? leaf.parent : right || left;
      if (target && target !== leaf.parent) {
        this.moveTab(leaf, target);
        moved = true;
      }
    }
    if (placeholder && placeholder.parent.children.length > 1) placeholder.detach();
    if (this.groups.left !== left) this.setGroup('left', left);
    if (this.groups.right !== right) this.setGroup('right', right);
    if (!moved && !switching && !placeholder) return;
    if (left && right && left !== right && root.children.length === 2) {
      root.setDirection?.('vertical');
      const width = oldCount > 2 ? 50 : saved.leftWidth || 50;
      left.setDimension?.(width);
      right.setDimension?.(100 - width);
      root.recomputeChildrenDimensions?.();
    }
    for (const tab of selected) if (tab?.parent) tab.parent.selectTab?.(tab);
    if (!full && switching) {
      const note = notes.find(l => leftPath(l) === saved.activeLeftFile);
      const source = readers[saved.activeRightIndex];
      if (note) left.selectTab(note);
      if (source) right.selectTab(source);
    }
    if (leaves.includes(active)) {
      active.parent.selectTab?.(active);
      this.workspace.setActiveLeaf(active, { focus: true });
    }
    this.workspace.requestSaveLayout?.();
  }

  async snapshot(classroom) {
    const beforeLayout = layoutSignature(classroom.savedLayout);
    const beforeRest = JSON.stringify([classroom.pdfStates, classroom.websites]);
    const captured = await this.captureClassroomLayout(classroom);
    const layoutChanged = layoutSignature(captured) !== beforeLayout;
    const restChanged = JSON.stringify([classroom.pdfStates, classroom.websites]) !== beforeRest;
    if (layoutChanged) {
      classroom.savedLayout = { ...captured, updatedAt: Date.now() };
    } else if (!classroom.savedLayout && (captured.leftFiles?.length || captured.rightItems?.length)) {
      classroom.savedLayout = { ...captured, updatedAt: Date.now() };
    }
    if (captured.mode === 'normal' && (layoutChanged || !classroom.normalLayout)) {
      classroom.normalLayout = structuredClone(classroom.savedLayout);
    }
    if (classroom.activeBookKey && classroom.savedLayout) {
      const bookEntry = (classroom.bookLayouts ||= {})[classroom.activeBookKey] ||= {};
      if (layoutChanged || !bookEntry.savedLayout) {
        bookEntry.savedLayout = structuredClone(classroom.savedLayout);
      }
      if (captured.mode === 'normal' && (layoutChanged || !bookEntry.normalLayout)) {
        bookEntry.normalLayout = structuredClone(classroom.savedLayout);
      }
    }
    return layoutChanged || restChanged;
  }

  activateClassroom(classroomId, options = { reset: false }) {
    return this.enqueue(async () => {
      const { store, webviewManager, tracker } = this.plugin;
      const incoming = store.getClassroom(classroomId);
      if (!incoming) return;
      clearTimeout(this.saveTimer);
      const outgoing = this.activeClassroom();
      if (!options.restore && outgoing && (incoming !== outgoing || options.reset)) await this.snapshot(outgoing);
      if (incoming === outgoing && (this.group('left') || this.group('right')) && !options.reset && !options.restore) {
        this.arrange(incoming);
        return;
      }

      this.plugin.logActivity?.(`Entering classroom "${incoming.name}"`);
      Promise.resolve(webviewManager?.prefetchClassroomCredentials(activeMaterials(incoming))).catch(error => this.report(error));
      await this.applyClassroomLayout(incoming, options);
      if (this.plugin.unloading) return;
      store.data.activeClassroomId = classroomId;
      store.data.lastClassroomId = classroomId;
      tracker?.recordActivity();
      await this.snapshot(incoming);
      await store.save();
      await this.classroomChanged(incoming);
      if (outgoing && outgoing !== incoming && !options.restore) await this.syncStudyLog();
    });
  }

  exitClassroom() {
    return this.enqueue(async () => {
      const classroom = this.activeClassroom();
      if (!classroom) return;
      clearTimeout(this.saveTimer);
      await this.snapshot(classroom);
      this.plugin.store.data.activeClassroomId = null;
      await this.plugin.store.save();
      this.plugin.logActivity?.(`Exited classroom "${classroom.name}"`);
      await this.classroomChanged(null);
      await this.syncStudyLog();
    });
  }

  async syncStudyLog() {
    try {
      await this.plugin.tracker?.syncToDailyNote();
    } catch (error) {
      this.report(error);
    }
  }

  async classroomChanged(classroom) {
    if (this.plugin.onClassroomChanged) await this.plugin.onClassroomChanged(classroom);
    else {
      this.plugin.paper?.applyClassroomSurface(classroom);
      this.plugin.explorer?.refresh(true);
    }
  }

  rootLeaves() {
    const leaves = [];
    const visit = node => {
      if (Array.isArray(node?.children)) {
        for (const child of node.children) visit(child);
      } else if (node?.view || typeof node?.getViewState === 'function') {
        leaves.push(node);
      }
    };
    visit(this.workspace.rootSplit);
    return leaves;
  }

  async captureClassroomLayout(classroom) {
    const normal = classroom.savedLayout?.mode === 'normal';
    const left = [];
    const right = [];
    const leaves = this.rootLeaves();
    for (const leaf of leaves) {
      const info = getState(leaf);
      if (this.inheritedTabs.has(leaf)) {
        const resource = filePath(leaf, info.state) ?? info.state?.id ?? info.state?.url;
        if (resource === this.inheritedTabs.get(leaf)) continue;
        this.inheritedTabs.delete(leaf);
      }
      if (info.type === 'webviewer') {
        const reader = this.plugin.webviewManager.readerFor?.(leaf.view);
        const site = reader?.websiteEntry();
        if (site && reader.state.classroomId === classroom.id && !excluded(classroom, site) &&
            (reader.pendingRestore || isSameBookOrCourse(site.url, reader.currentUrl()))) {
          await reader.captureProgress();
          if (normal || !right.some(row => row.item.id === site.id)) right.push({ leaf, item: webState(site) });
        }
        continue;
      }
      const resource = info.type === VIEW_TYPE_SHAKTHI_WEB
        ? info.state?.item ?? info.state?.website ?? info.state : filePath(leaf, info.state);
      if (resource && excluded(classroom, resource)) continue;
      const path = leftPath(leaf, info);
      if (path) {
        left.push({ leaf, path });
      } else if (info.type === VIEW_TYPE_SHAKTHI_WEB) {
        const item = await this.captureWebsite(leaf, info.state, classroom);
        if (item && (normal || !item.id || !right.some(row => row.item.id === item.id))) right.push({ leaf, item });
      } else if (isPdfFile(filePath(leaf, info.state))) {
        const file = filePath(leaf, info.state);
        const observed = this.plugin.memory?.capturePdfLeafState(leaf);
        const old = classroom.pdfStates?.[file];
        const page = observed?.page ?? info.state?.page ?? old?.page;
        const zoom = observed?.zoom ?? info.state?.zoom ?? old?.zoom;
        if (Number.isFinite(page) && Number.isFinite(zoom) && (page !== old?.page || zoom !== old?.zoom)) {
          (classroom.pdfStates ??= {})[file] = { page, zoom, updatedAt: Date.now() };
        }
        right.push({ leaf, item: { kind: 'pdf', file, page, zoom } });
      }
    }
    const active = this.workspace.activeLeaf;
    const saved = classroom.savedLayout;
    const full = saved?.mode === 'full';
    const findSelected = (entries, role) => {
      const activeIndex = entries.findIndex(({ leaf }) => leaf === active);
      if (activeIndex >= 0) return activeIndex;
      if (full) {
        const prior = saved.rightItems?.[saved.activeRightIndex];
        return entries.findIndex(row => role === 'left' ? row.path === saved.activeLeftFile :
          prior && (row.item.id || row.item.file || row.item.url) === (prior.id || prior.file || prior.url));
      }
      const group = this.group(role);
      return entries.findIndex(({ leaf }) => leaf === selectedLeaf(group ?? leaf.parent));
    };
    return {
      mode: normal ? 'normal' : full ? 'full' : 'split',
      ...(normal ? { tree: require('./normal-layout').captureTree(this.workspace, left, right) } : {}),
      ...(full ? { tabOrder: leaves.flatMap(leaf => {
        const note = left.find(row => row.leaf === leaf);
        if (note) return [{ path: note.path }];
        const index = right.findIndex(row => row.leaf === leaf);
        return index < 0 ? [] : [{ reader: index }];
      }) } : {}),
      leftWidth: (!full && this.splitWidth(left[0]?.leaf.parent, right[0]?.leaf.parent)) || saved?.leftWidth || 50,
      leftFiles: left.map(entry => entry.path),
      activeLeftFile: left[findSelected(left, 'left')]?.path ?? left[0]?.path ?? null,
      rightItems: right.map(entry => entry.item),
      activeRightIndex: Math.max(0, findSelected(right, 'right')),
      activeSide: right.some(entry => entry.leaf === active) ? 'right'
        : left.some(entry => entry.leaf === active) ? 'left' : classroom.savedLayout?.activeSide,
    };
  }

  splitWidth(left, right) {
    if (!left || !right || left === right) return undefined;
    const a = left.containerEl?.getBoundingClientRect?.().width;
    const b = right.containerEl?.getBoundingClientRect?.().width;
    if (a > 0 && b > 0) return Math.round(1000 * a / (a + b)) / 10;
    return undefined;
  }

  async captureWebsite(leaf, state, classroom) {
    const entry = webState(state?.item ?? state?.website ?? state);
    if (!entry) return null;
    const pinned = classroom.websites?.find(item => entry.id ? item.id === entry.id : item.url === entry.url);
    const previous = classroom.savedLayout?.rightItems?.find(item => item.kind === 'web'
      && (entry.id ? item.id === entry.id : item.url === entry.url));
    const item = pinned ?? { ...entry, ...previous };
    const guest = leaf.view?.wv;
    if (guest && this.plugin.memory && (!pinned || !leaf.view.captureProgress)) {
      try {
        const url = guest.getURL?.() || item.url;
        if (url === item.url || isSameBookOrCourse(item.startUrl ?? item.url, url)) {
          const progress = await this.plugin.memory.captureWebviewState(guest);
          this.plugin.memory.updateWebsiteProgress(item, progress, url);
        }
      } catch (error) {
        if (guest.isConnected) this.report(error);
      }
    }
    if (pinned && guest && leaf.view.captureProgress) {
      try {
        await leaf.view.captureProgress();
      } catch (error) {
        if (guest.isConnected) this.report(error);
      }
    }
    return webState(item);
  }

  defaultLayout(original) {
    const classroom = activeMaterials(original);
    const leftFiles = [...new Set([...(classroom.notePaths ?? []), ...(classroom.canvasPaths ?? [])])];
    if (leftFiles.length === 0) {
      const newest = this.plugin.app.vault.getMarkdownFiles().reduce((latest, file) => {
        const inClassroom = classroom.folderPaths?.some(folder => folder === '/' || folder === ''
          || file.path.startsWith(folder.replace(/\/$/, '') + '/'));
        return !excluded(original, file.path) && inClassroom && (!latest || file.stat.mtime > latest.stat.mtime) ? file : latest;
      }, null);
      if (newest) leftFiles.push(newest.path);
    }
    return {
      leftFiles,
      rightItems: [
        ...(classroom.websites ?? []).map(item => ({ ...item, kind: 'web' })),
        ...(classroom.pdfPaths ?? []).map(file => ({ ...classroom.pdfStates?.[file], kind: 'pdf', file })),
      ],
    };
  }

  defaultBookLayout(original, bookOrKey, bookEntry) {
    const classroom = activeMaterials(original);
    const { sourceInfo } = require('./book-notes');
    let book = typeof bookOrKey === 'object' ? bookOrKey : null;
    const bookKey = typeof bookOrKey === 'string' ? bookOrKey : book?.key;
    if (!book && bookKey) {
      if (bookKey.startsWith('pdf:')) {
        const pdf = bookKey.slice(4);
        if (classroom.pdfPaths?.includes(pdf)) book = { key: bookKey, pdf, value: pdf, files: [], extras: [] };
      } else {
        const site = (classroom.websites || []).find(s => {
          try { return sourceInfo(s).key === bookKey; } catch { return false; }
        });
        if (site) book = { key: bookKey, url: site.url, value: site, files: [], extras: [] };
      }
    }
    const rightItems = [];
    if (book?.pdf && !excluded(original, book.pdf)) {
      rightItems.push({ ...original.pdfStates?.[book.pdf], kind: 'pdf', file: book.pdf });
    } else if ((book?.value || book?.url) && !excluded(original, book.value || book)) {
      rightItems.push({ ...(book.value || book), kind: 'web' });
    }
    for (const extra of book?.extras || []) {
      if (excluded(original, extra.value)) continue;
      if (extra.pdf) rightItems.push({ ...original.pdfStates?.[extra.value], kind: 'pdf', file: extra.value });
      else rightItems.push({ ...extra.value, kind: 'web' });
    }
    const leftFiles = [];
    const vault = this.plugin.app.vault;
    const addLeft = path => {
      if (path && isLeftFile(path) && !excluded(original, path) && vault.getAbstractFileByPath(path) && !leftFiles.includes(path)) {
        leftFiles.push(path);
      }
    };
    if (bookEntry?.pinnedNote) addLeft(bookEntry.pinnedNote);
    const chapterFiles = book?.files || (book && this.plugin.bookNotes
      ? this.plugin.bookNotes.chapters(this.plugin.bookNotes.folder(book, original))
      : []);
    for (const f of chapterFiles) addLeft(f.path);
    if (!leftFiles.length) {
      const folder = book?.folder || (book && this.plugin.bookNotes?.folder(book, original));
      if (folder && this.plugin.bookNotes) addLeft(this.plugin.bookNotes.indexPath(folder));
    }
    if (!leftFiles.length && bookKey) {
      for (const link of original.topicLinks || []) {
        if (link.book === bookKey) addLeft(link.topic);
      }
    }
    if (!leftFiles.length) {
      const currentNote = leftPath(this.getActiveLeftMarkdownLeaf() || {});
      if (currentNote) addLeft(currentNote);
    }
    let activeLeftFile = bookEntry?.pinnedNote && leftFiles.includes(bookEntry.pinnedNote)
      ? bookEntry.pinnedNote
      : null;
    if (!activeLeftFile && leftFiles.length) {
      activeLeftFile = leftFiles.reduce((latest, path) => {
        const file = vault.getAbstractFileByPath(path);
        const prev = latest && vault.getAbstractFileByPath(latest);
        return !prev || (file?.stat?.mtime ?? 0) >= (prev?.stat?.mtime ?? 0) ? path : latest;
      }, null);
    }
    return {
      mode: original.savedLayout?.mode === 'full' ? 'full' : 'split',
      leftWidth: original.savedLayout?.leftWidth || 50,
      leftFiles,
      activeLeftFile: activeLeftFile ?? leftFiles[0] ?? null,
      rightItems,
      activeRightIndex: 0,
    };
  }

  async applyClassroomLayout(classroom, options = { reset: false }) {
    const bookKey = options.bookKey;
    const bookEntry = bookKey ? (classroom.bookLayouts?.[bookKey] ||
      (options.book?.originKey && classroom.bookLayouts?.[options.book.originKey])) : null;
    const sourceTarget = bookKey ? bookEntry : classroom;
    const normal = options.normal || (!options.manual && sourceTarget?.savedLayout?.mode === 'normal' &&
      sourceTarget?.normalLayout?.updatedAt > sourceTarget.savedLayout.updatedAt);
    const previous = normal ? sourceTarget?.normalLayout : options.manual ? sourceTarget?.manualLayout : sourceTarget?.savedLayout;
    const leftFiles = (previous?.leftFiles || []).filter(path => !excluded(classroom, path));
    const rightItems = (previous?.rightItems || []).filter(item =>
      !excluded(classroom, item.kind === 'pdf' ? item.file : item));
    const selected = previous?.rightItems?.[previous.activeRightIndex];
    const saved = !options.reset && (options.manual || leftFiles.length || rightItems.length)
      ? { ...previous, leftFiles, rightItems, activeRightIndex: Math.max(0, rightItems.indexOf(selected)) }
      : bookKey
        ? this.defaultBookLayout(classroom, options.book || bookKey, bookEntry)
        : this.defaultLayout(classroom);
    const validLeftPaths = [...new Set(saved.leftFiles ?? [])].filter(path =>
      isLeftFile(path) && Boolean(this.plugin.app.vault.getAbstractFileByPath(path)));
    const validRightTargets = (saved.rightItems ?? [])
      .map((item, index) => [index, this.resolveReaderItem(classroom, item, options)])
      .filter(([, target]) => this.validReaderItem(target));

    if (!validLeftPaths.length && !validRightTargets.length) {
      if (options.normal) {
        classroom.savedLayout = { ...classroom.savedLayout, mode: 'normal' };
        this.arrange(classroom);
        return;
      }

      if (options.manual) throw new Error('None of the saved tabs are available in this classroom.');
      if (options.reset && classroom.savedLayout) {
        classroom.savedLayout = { ...classroom.savedLayout, mode: 'split', leftWidth: 50 };
        this.arrange(classroom, true);
      }
      // Keep existing tabs visible without saving them into a new classroom.
      this.clearGroupRoles();
      this.lastMarkdown = null;
      this.inheritedTabs = new WeakMap(this.rootLeaves().map(leaf => {
        const { state } = getState(leaf);
        return [leaf, filePath(leaf, state) ?? state?.id ?? state?.url];
      }));
      this.plugin.logActivity?.(`Classroom "${classroom.name}" has no notes or websites to open yet`);
      return;
    }

    const outgoing = this.rootLeaves();
    // On plugin reload native readers can outlive their Shakthi wrappers.
    // Only replace a reader in its saved slot, once its replacement opened.
    const restoredReaders = new Set();
    if (options.restore && saved.mode === 'normal') {
      const match = (node, live) => {
        if (!live?.children) return;
        node?.children?.forEach((child, index) => match(child, live.children[index]));
        node?.tabs?.forEach((tab, index) => {
          const leaf = live.children[index];
          const item = previous.rightItems?.[tab.reader];
          if (!leaf || item?.kind !== 'web' || !rightItems.includes(item)) return;
          const info = getState(leaf);
          if (info.type === 'webviewer' && info.state?.url &&
              [item.url, item.resumeUrl].includes(info.state.url)) restoredReaders.add(leaf);
        });
      };
      match(previous.tree, this.workspace.rootSplit);
    }
    const activeBefore = this.workspace.activeLeaf;
    let left = null;
    let right = null;
    let finishNormal;
    const openedLeft = new Map();
    const openedRight = new Map();
    try {
      if (saved.mode === 'normal' && saved.tree) {
        finishNormal = await require('./normal-layout').restoreTree(this, classroom, previous, options);
      }
      if (!finishNormal) {
        if (validLeftPaths.length) {
          left = this.createTabGroup();
          for (const path of validLeftPaths) {
            const file = this.plugin.app.vault.getAbstractFileByPath(path);
            const leaf = openedLeft.size ? this.newTab(left.parent) : left;
            await openStudyFile(leaf, file);
            openedLeft.set(path, leaf);
            this.plugin.logActivity?.(`Opened note: ${path.split('/').pop()}`);
          }
        }
        if (validRightTargets.length) {
          right = left && saved.mode === 'full' ? this.newTab(left.parent) : left
            ? this.workspace.createLeafBySplit(left, 'vertical')
            : this.createTabGroup();
          for (const [index, target] of validRightTargets) {
            const leaf = openedRight.size ? this.newTab(right.parent) : right;
            await this.openReader(leaf, { ...target, classroomId: classroom.id });
            openedRight.set(index, leaf);
          }
        }
        if (saved.mode === 'full' && saved.tabOrder?.length) {
          const order = saved.tabOrder.map(entry => entry.path ? openedLeft.get(entry.path)
            : openedRight.get(rightItems.indexOf(previous.rightItems[entry.reader])));
          let pos = 0;
          for (const leaf of new Set(order.filter(Boolean))) {
            const group = leaf.parent;
            if (group.children[pos] !== leaf) {
              group.removeChild(leaf);
              group.insertChild(pos, leaf);
            }
            pos++;
          }
        }
      }
    } catch (error) {
      for (const leaf of this.rootLeaves()) {
        if (!outgoing.includes(leaf)) leaf.detach();
      }
      if (outgoing.includes(activeBefore)) {
        this.workspace.setActiveLeaf(activeBefore);
      }
      throw error;
    }

    this.clearGroupRoles();
    if (left) this.setGroup('left', left.parent);
    if (right) this.setGroup('right', right.parent);
    for (const leaf of outgoing) {
      const info = getState(leaf);
      if (leftPath(leaf, info) || isPdfFile(filePath(leaf, info.state))
        || info.type === VIEW_TYPE_SHAKTHI_WEB || info.type === 'empty'
        || (info.type === 'webviewer' && (this.managedReader(leaf) || (finishNormal && restoredReaders.has(leaf))))) {
        leaf.detach();
      }
    }
    if (finishNormal) {
      classroom.savedLayout = structuredClone(previous);
      finishNormal();
      this.arrange(classroom);
      return;
    }
    if (options.reset || options.manual || options.bookKey) {
      classroom.savedLayout = structuredClone({ ...saved, mode: saved.mode || 'split',
        leftWidth: saved.leftWidth || 50, updatedAt: Date.now() });
    }
    this.arrange(classroom, Boolean(options.reset));
    const root = this.workspace.rootSplit;
    if (this.groups.left !== this.groups.right && this.groups.left && this.groups.right && root.children.length === 2
      && root.children.includes(this.groups.left) && root.children.includes(this.groups.right)) {
      root.setDirection?.('vertical');
      const width = saved.leftWidth > 0 && saved.leftWidth < 100 ? Number(saved.leftWidth) : 50;
      this.groups.left.setDimension?.(width);
      this.groups.right.setDimension?.(100 - width);
      root.recomputeChildrenDimensions?.();
    }
    const selectedLeft = left ? (openedLeft.get(saved.activeLeftFile) ?? openedLeft.values().next().value ?? left) : null;
    this.lastMarkdown = selectedLeft && getState(selectedLeft).type === 'markdown' ? selectedLeft : null;
    const selectedRight = right ? (openedRight.get(saved.activeRightIndex) ?? openedRight.values().next().value ?? right) : null;
    if (selectedLeft) this.groups.left?.selectTab?.(selectedLeft);
    if (selectedRight) this.groups.right?.selectTab?.(selectedRight);
    const focusTarget = (saved.activeSide === 'right' && selectedRight) || (!selectedLeft && selectedRight)
      ? selectedRight : selectedLeft;
    if (focusTarget) {
      focusTarget.parent.selectTab?.(focusTarget);
      this.workspace.setActiveLeaf(focusTarget, { focus: true });
    }
  }

  resolveReaderItem(classroom, item, options = {}) {
    if (item.kind === 'pdf') {
      if (options.bookManual && Number.isFinite(item.page)) {
        const zoom = Number.isFinite(item.zoom) ? item.zoom : (classroom.pdfStates?.[item.file]?.zoom ?? 1);
        (classroom.pdfStates ??= {})[item.file] = { page: item.page, zoom, updatedAt: Date.now() };
        return { ...classroom.pdfStates[item.file], ...item };
      }
      return { ...item, ...classroom.pdfStates?.[item.file] };
    }
    const pinned = classroom.websites?.find(entry => item.id ? entry.id === item.id : entry.url === item.url);
    if (options.bookManual && pinned) {
      Object.assign(pinned, {
        resumeUrl: item.resumeUrl || item.url,
        scrollState: item.scrollState ?? null,
        videoTime: item.videoTime ?? 0,
      });
      return { ...pinned, ...item, kind: 'web' };
    }
    return pinned ? { ...pinned, kind: 'web' } : item;
  }

  managedReader(leaf) {
    const reader = this.plugin.webviewManager.native?.get(leaf.view);
    return reader?.managed && isSameBookOrCourse(reader.websiteEntry()?.url || reader.state.url, reader.currentUrl());
  }

  createTabGroup() {
    // createLeafInParent(rootSplit, ...) creates a bare pane in Obsidian.
    // Split an existing group instead so the first file also gets a tab strip.
    const leaves = this.rootLeaves();
    const anchor = leaves.find(leaf => leaf.parent !== this.workspace.rootSplit &&
      typeof leaf.parent?.selectTab === 'function') ?? leaves[0];
    if (anchor) return this.workspace.createLeafBySplit(anchor, 'vertical', true);
    return this.workspace.getLeaf?.('tab') ?? this.workspace.createLeafInParent(this.workspace.rootSplit, 0);
  }

  newTab(group) {
    return this.workspace.createLeafInParent(group, group.children.length);
  }

  clearGroupRoles() {
    this.setGroup('left', null);
    this.setGroup('right', null);
  }

  group(role) {
    const group = this.groups[role];
    return group && this.rootLeaves().some(leaf => leaf.parent === group) ? group : null;
  }

  setGroup(role, group) {
    const cssClass = role === 'left' ? LEFT_CLASS : RIGHT_CLASS;
    this.groups[role]?.containerEl?.classList.remove(cssClass);
    this.groups[role] = group;
    group?.containerEl?.classList.add(cssClass);
    if (role === 'left') this.plugin.syncNoteMode?.();
  }

  ensureGroup(role) {
    if (this.activeClassroom()?.savedLayout?.mode === 'normal') {
      const active = this.workspace.activeLeaf;
      if (this.rootLeaves().includes(active)) return active.parent;
      return this.rootLeaves()[0]?.parent ?? this.createTabGroup().parent;
    }
    if (this.activeClassroom()?.savedLayout?.mode === 'full') {
      const group = this.rootLeaves()[0]?.parent ?? this.createTabGroup().parent;
      this.setGroup('left', group);
      this.setGroup('right', group);
      return group;
    }
    const assigned = this.group(role);
    if (assigned) return assigned;

    const leaves = this.rootLeaves();
    const other = this.group(role === 'left' ? 'right' : 'left');
    const candidate = leaves.find(leaf => leaf.parent !== other && this.isRole(leaf, role)
      && leaf.parent.children.every(sibling => this.isRole(sibling, role) || getState(sibling).type === 'empty'));
    const anchor = selectedLeaf(other) ?? leaves[0];
    const leaf = candidate ?? (anchor
      ? this.workspace.createLeafBySplit(anchor, 'vertical', role === 'left')
      : this.createTabGroup());
    this.setGroup(role, leaf.parent);
    return leaf.parent;
  }

  isRole(leaf, role) {
    const info = getState(leaf);
    return role === 'left' ? Boolean(leftPath(leaf, info))
      : info.type === VIEW_TYPE_SHAKTHI_WEB || info.type === 'webviewer' || isPdfFile(filePath(leaf, info.state));
  }

  openNoteOrCanvasInLeftPane(filePath, { room } = {}) {
    return this.enqueue(async () => {
      if (room && room !== this.activeClassroom()) return null;
      const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
      if (!file || !isLeftFile(filePath)) return null;
      this.plugin.logActivity?.(`Opened note: ${filePath.split('/').pop()}`);
      return this.openRouted('left', leaf => leftPath(leaf) === filePath, leaf => openStudyFile(leaf, file));
    });
  }

  webLinkItem(href, title) {
    const url = studyUrl(href);
    if (!url) return null;
    const time = parseTimestampFromUrl(url.href);
    if (time !== null && url.hash.startsWith('#shakthi-t=')) url.hash = '';
    const sites = this.activeClassroom()?.websites || [];
    const site = sites.find(s => s.url === url.href) ||
      sites.find(s => isSameBookOrCourse(s.startUrl || s.url, url.href));
    // Keep the book's identity and browser, but follow the citation instead
    // of resuming the last chapter or scroll position.
    return {
      kind: 'web', url: url.href, title: site?.title || title || url.hostname,
      ...(site && { id: site.id, startUrl: site.startUrl || site.url, browser: site.browser }),
      ...(time === null ? { original: true } : { videoTime: time, seekTo: time }),
    };
  }

  async openResourceLink(room, item) {
    if (room !== this.activeClassroom()) return;
    if (room.savedLayout?.mode === 'full') await this.toggleLayout();
    if (room === this.activeClassroom()) return this.openWebsiteOrPdfInRightPane(item, room);
  }

  matchesCitation(leaf, item) {
    const { type, state } = getState(leaf);
    if (type !== 'webviewer' && type !== VIEW_TYPE_SHAKTHI_WEB) return false;
    const reader = type === 'webviewer' ? this.plugin.webviewManager.native?.get(leaf.view) : leaf.view;
    const saved = state?.item ?? state?.website ?? state;
    const current = reader?.currentUrl?.() || saved?.url;
    if (sameReaderResource(item.url, current)) return true;
    // Other publishers can use a saved book root to identify sibling chapters.
    return Boolean(item.id && item.startUrl && isSameBookOrCourse(item.startUrl, current) &&
      (reader?.state?.id || saved?.id) === item.id);
  }

  openWebsiteOrPdfInRightPane(item, citationRoom = null) {
    return this.enqueue(async () => {
      if (citationRoom && citationRoom !== this.activeClassroom()) return null;
      if (!this.validReaderItem(item)) return null;
      if (citationRoom && item.kind === 'web') {
        const group = this.ensureGroup('right');
        const current = selectedLeaf(group);
        const match = leaf => this.matchesCitation(leaf, item);
        const existing = current && match(current) ? current : group.children.find(match);
        // Follow the citation in the existing reader even if preferences changed.
        const target = existing ? { ...item, browser: getState(existing).type === 'webviewer' ? 'native' : 'shakthi' } : item;
        return this.openRouted('right', leaf => leaf === existing, leaf => this.openReader(leaf, target), true);
      }
      const native = this.plugin.webviewManager.native;
      const resumeOriginal = item.kind === 'web' && item.id && this.rootLeaves().some(leaf => {
        const reader = native?.get(leaf.view) || leaf.view;
        return reader?.originalOnly && reader.state?.id === item.id;
      });
      return this.openRouted('right', leaf => {
        const info = getState(leaf);
        if (item.kind === 'pdf') return filePath(leaf, info.state) === item.file;
        if (browserFor(item, this.plugin.store.data) === 'native') {
          if (info.type !== 'webviewer') return false;
          const reader = this.plugin.webviewManager.native?.get(leaf.view);
          return info.state?.url === (item.resumeUrl || item.url) ||
            Boolean(item.id && reader?.state.id === item.id && isSameBookOrCourse(item.url, reader.currentUrl()));
        }
        if (info.type !== VIEW_TYPE_SHAKTHI_WEB) return false;
        const state = info.state?.item ?? info.state?.website ?? info.state;
        return Boolean(item.id && state?.id === item.id || state?.url === item.url);
      }, leaf => this.openReader(leaf, item),
      (item.kind === 'web' && (item.original || resumeOriginal || Number.isFinite(item.seekTo))) ||
      (item.kind === 'pdf' && Boolean(item.subpath || Number.isFinite(item.page))));
    });
  }

  validReaderItem(item) {
    if (item?.kind === 'web') return Boolean(webState(item));
    return item?.kind === 'pdf' && isPdfFile(item.file) && Boolean(this.plugin.app.vault.getAbstractFileByPath(item.file));
  }

  async openReader(leaf, item) {
    if (item.kind === 'web') {
      this.plugin.logActivity?.(`Opening URL: ${item.title || item.url}`);
      await this.plugin.webviewManager.openUrlInLeaf(leaf, item);
    } else {
      const page = item.page ?? 1;
      this.plugin.logActivity?.(`Opened PDF: ${item.file.split('/').pop()} (p. ${page})`);
      await this.plugin.memory.openPdfAtSavedPage(leaf, item.file, item);
    }
  }

  async openRouted(role, matches, open, updateExisting = false) {
    const group = this.ensureGroup(role);
    let leaf = group.children.find(matches);
    if (!leaf) {
      const empty = group.children.find(tab => getState(tab).type === 'empty' && !getState(tab).pinned);
      leaf = empty ?? this.newTab(group);
      try {
        await open(leaf);
      } catch (error) {
        if (!empty) leaf.detach();
        throw error;
      }
    } else if (updateExisting) {
      await open(leaf);
    }
    this.inheritedTabs.delete(leaf);
    this.workspace.setActiveLeaf(leaf, { focus: true });
    return leaf;
  }

  getActiveLeftMarkdownLeaf() {
    if (this.activeClassroom()?.savedLayout?.mode === 'normal') {
      const leaves = this.rootLeaves();
      return [this.workspace.activeLeaf, this.lastMarkdown, ...leaves].find(leaf =>
        leaves.includes(leaf) && getState(leaf).type === 'markdown' && leaf.view?.editor) || null;
    }
    const group = this.group('left');
    const active = selectedLeaf(group);
    const isMarkdown = leaf => leaf && getState(leaf).type === 'markdown' && leaf.view?.editor;
    if (isMarkdown(active)) return active;
    if (group?.children.includes(this.lastMarkdown) && isMarkdown(this.lastMarkdown)) return this.lastMarkdown;
    return group?.children.find(isMarkdown) ?? null;
  }

  toggleStudyFocus() {
    const leftGroup = this.group('left');
    const rightGroup = this.group('right');
    const leftLeaf = selectedLeaf(leftGroup) || this.getActiveLeftMarkdownLeaf();
    const rightLeaf = selectedLeaf(rightGroup);
    if (!leftLeaf && !rightLeaf) return false;
    const active = this.workspace.activeLeaf;
    if (leftGroup && leftGroup === rightGroup) {
      const target = this.isRole(active ?? leftLeaf, 'right') ? this.getActiveLeftMarkdownLeaf() :
        leftGroup.children.find(l => this.isRole(l, 'right'));
      if (!target) return false;
      this.workspace.setActiveLeaf(target, { focus: true });
      return true;
    }
    const inLeft = active && (active === leftLeaf || active.parent === leftGroup);
    const target = inLeft && rightLeaf ? rightLeaf : (leftLeaf || rightLeaf);
    if (!target) return false;
    this.workspace.setActiveLeaf(target, { focus: true });
    if (target.view?.editor?.focus) target.view.editor.focus();
    else {
      const wv = target.view?.wv || target.view?.contentEl?.querySelector?.('webview');
      wv?.focus?.();
    }
    return true;
  }

  isUntitledRoot(file) {
    return /^Untitled(?: \d+)?\.md$/i.test(file?.path ?? '');
  }

  async moveNewNote(file, classroomId) {
    const room = this.plugin.store.getClassroom(classroomId);
    const folderPath = room?.folderPaths?.find(path => !excluded(room, path))?.replace(/\/$/, '');
    if (!folderPath || !this.isUntitledRoot(file)) return;
    const { vault, fileManager } = this.plugin.app;
    const folder = vault.getAbstractFileByPath(folderPath);
    if (!Array.isArray(folder?.children)) return;
    let target = folderPath + '/' + file.path;
    for (let suffix = 1; vault.getAbstractFileByPath(target); suffix++) {
      target = folderPath + '/' + file.path.slice(0, -3) + ' ' + suffix + '.md';
    }
    await fileManager.renameFile(file, target);
    this.plugin.logActivity?.(`Moved new note to ${target}`);
  }
}

module.exports = { LayoutManager };
