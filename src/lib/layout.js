const { activeMaterials, excluded } = require('./materials');
const { VIEW_TYPE_SHAKTHI_WEB, isSameBookOrCourse } = require('./webview');
const { browserFor } = require('./browser');

const LEFT_CLASS = 'shakthi-left-pane';
const RIGHT_CLASS = 'shakthi-reader-pane';
const CAPTURE_INTERVAL_MS = 15000;
const SAVE_DELAY_MS = 350;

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
      if (leaf?.parent === this.groups.left && getState(leaf).type === 'markdown') this.lastMarkdown = leaf;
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
      const stamped = { ...layout, updatedAt: Date.now() };
      room.savedLayout = stamped;
      room.manualLayout = structuredClone(stamped);
      try {
        await this.plugin.store.save();
      } catch (error) {
        room.manualLayout = previous;
        throw error;
      }
      this.plugin.logActivity?.('Saved layout for ' + room.name);
    });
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
      this.plugin.logActivity?.('Restored saved layout for ' + room.name);
    });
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
      if (incoming === outgoing && this.group('left') && this.group('right') && !options.reset && !options.restore) {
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
    const left = [];
    const right = [];
    for (const leaf of this.rootLeaves()) {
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
          if (!right.some(row => row.item.id === site.id)) right.push({ leaf, item: webState(site) });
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
        if (item && (!item.id || !right.some(row => row.item.id === item.id))) right.push({ leaf, item });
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
    const findSelected = (entries, role) => {
      const activeIndex = entries.findIndex(({ leaf }) => leaf === active);
      if (activeIndex >= 0) return activeIndex;
      const group = this.group(role);
      return entries.findIndex(({ leaf }) => leaf === selectedLeaf(group ?? leaf.parent));
    };
    return {
      leftWidth: this.splitWidth(left[0]?.leaf.parent, right[0]?.leaf.parent),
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

  async applyClassroomLayout(classroom, options = { reset: false }) {
    const previous = options.manual ? classroom.manualLayout : classroom.savedLayout;
    const leftFiles = (previous?.leftFiles || []).filter(path => !excluded(classroom, path));
    const rightItems = (previous?.rightItems || []).filter(item =>
      !excluded(classroom, item.kind === 'pdf' ? item.file : item));
    const selected = previous?.rightItems?.[previous.activeRightIndex];
    const saved = !options.reset && (options.manual || leftFiles.length || rightItems.length)
      ? { ...previous, leftFiles, rightItems, activeRightIndex: Math.max(0, rightItems.indexOf(selected)) }
      : this.defaultLayout(classroom);
    const validLeftPaths = [...new Set(saved.leftFiles ?? [])].filter(path =>
      isLeftFile(path) && Boolean(this.plugin.app.vault.getAbstractFileByPath(path)));
    const validRightTargets = (saved.rightItems ?? [])
      .map((item, index) => [index, this.resolveReaderItem(classroom, item)])
      .filter(([, target]) => this.validReaderItem(target));

    if (!validLeftPaths.length && !validRightTargets.length) {
      if (options.manual) throw new Error('The saved tabs are unavailable or no longer active in this classroom.');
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
    const activeBefore = this.workspace.activeLeaf;
    let left = null;
    let right = null;
    const openedLeft = new Map();
    const openedRight = new Map();
    try {
      if (validLeftPaths.length) {
        left = this.createTabGroup();
        for (const path of validLeftPaths) {
          const file = this.plugin.app.vault.getAbstractFileByPath(path);
          const leaf = openedLeft.size ? this.newTab(left.parent) : left;
          await leaf.openFile(file);
          openedLeft.set(path, leaf);
          this.plugin.logActivity?.(`Opened note: ${path.split('/').pop()}`);
        }
      }
      if (validRightTargets.length) {
        right = left
          ? this.workspace.createLeafBySplit(left, 'vertical')
          : this.createTabGroup();
        for (const [index, target] of validRightTargets) {
          const leaf = openedRight.size ? this.newTab(right.parent) : right;
          await this.openReader(leaf, { ...target, classroomId: classroom.id });
          openedRight.set(index, leaf);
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
        || (info.type === 'webviewer' && this.managedReader(leaf))) {
        leaf.detach();
      }
    }
    const root = this.workspace.rootSplit;
    if (this.groups.left && this.groups.right && root.children.length === 2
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
    if (focusTarget) this.workspace.setActiveLeaf(focusTarget, { focus: true });
  }

  resolveReaderItem(classroom, item) {
    if (item.kind === 'pdf') return { ...item, ...classroom.pdfStates?.[item.file] };
    const pinned = classroom.websites?.find(entry => item.id ? entry.id === item.id : entry.url === item.url);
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
  }

  ensureGroup(role) {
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

  openNoteOrCanvasInLeftPane(filePath, { compare = false } = {}) {
    return this.enqueue(async () => {
      const file = this.plugin.app.vault.getAbstractFileByPath(filePath);
      if (!file || !isLeftFile(filePath)) return null;
      this.plugin.logActivity?.(`Opened note: ${filePath.split('/').pop()}`);
      const anchor = compare && selectedLeaf(this.group('left'));
      if (anchor && leftPath(anchor)) {
        const pane = this.workspace.createLeafBySplit(anchor, 'vertical');
        try {
          await pane.openFile(file);
          this.workspace.setActiveLeaf(pane, { focus: true });
          return pane;
        } catch (error) {
          pane.detach();
          throw error;
        }
      }
      return this.openRouted('left', leaf => leftPath(leaf) === filePath, leaf => leaf.openFile(file));
    });
  }

  openWebsiteOrPdfInRightPane(item) {
    return this.enqueue(async () => {
      if (!this.validReaderItem(item)) return null;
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
