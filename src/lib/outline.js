const { publisher, refreshWebBook, webNotes, target } = require('./web-outline');
const { completed } = require('./lecture-progress');
const { createLectureNote } = require('./course');

function outlineFor(material) {
  if (material.course) return material.course.items;
  return material.files.map(file => ({ id: file.path, title: file.basename, note: file.path, file }));
}

function renderOutline(context) {
  const { explorer, room, material, button: titleButton, wrap, icon, Menu, library, openBook } = context;
  const { plugin } = explorer;
  const { layout, store, app } = plugin;
  const course = material.course;
  const key = course ? material.id : material.key;
  const web = !course && publisher(material.url);
  const roots = web && room.webOutlines?.[key];
  const draft = course && explorer.courseDraft?.site === material && explorer.courseDraft;
  const expanded = !!draft || room.expandedOutlines?.includes(key) || false;
  let button = titleButton;
  const bookmarksOnly = material.pdf && !material.parts && !material.files.length;
  if (material.pdf) {
    titleButton.classList.add('sh-pdf-title');
    titleButton.title = 'Open ' + material.pdf;
    if (bookmarksOnly && require('./pdf-outline').cachedBookmarks(app.vault, material.pdf)?.length === 0) return;
    button = wrap.createEl('button', { cls: 'sh-pdf-toggle' });
    button.setAttribute('aria-label', 'Outline for ' + (material.label || material.title || material.pdf));
    wrap.prepend(button);
  }
  const arrow = button.createSpan({ cls: 'sh-outline-arrow' });
  icon(arrow, expanded ? 'chevron-down' : 'chevron-right');
  button.prepend(arrow);
  button.dataset.shakthiControl = 'outline-' + key;
  button.title = (expanded ? 'Collapse ' : 'Expand ') + (material.label || material.title || material.pdf);
  button.setAttribute('aria-expanded', String(expanded));
  button.onclick = () => explorer.run(async () => {
    const keys = new Set(room.expandedOutlines);
    if (keys.has(key)) keys.delete(key);
    else keys.add(key);
    room.expandedOutlines = [...keys];
    explorer.refresh(true);
    await store.save();
    if (web && keys.has(key) && !roots) await refreshWebBook(explorer, room, material, openBook);
  });
  if (!expanded) return;
  const body = wrap.parentElement.createDiv({ cls: 'sh-book-notes sh-outline' });
  if (draft) {
    button.onclick = () => body.querySelector('button')?.focus();
    return renderOrder(body, context, draft);
  }
  if (material.pdf) {
    let bookmarks = body;
    if (material.parts) {
      context.showChapterPages = require('./pdf-chapters').renderParts(body, explorer, room, material, icon);
      bookmarks = body.createEl('details');
      const summary = bookmarks.createEl('summary', { text: 'Full PDF bookmarks and notes' });
      const marker = summary.createSpan();
      summary.prepend(marker);
      icon(marker, 'chevron-right');
      bookmarks.ontoggle = () => icon(marker, bookmarks.open ? 'chevron-down' : 'chevron-right');
    }
    context.onEmptyBookmarks = () => {
      if (bookmarksOnly) {
        if (button.matches(':focus')) titleButton.focus({ preventScroll: true });
        button.remove();
        body.remove();
      } else if (material.parts && !material.files.length) {
        bookmarks.remove();
      }
    };
    require('./pdf-outline').renderBookmarks(bookmarks, context, renderEntry);
    return;
  }
  if (roots?.length) {
    const matches = webNotes(material, roots, app.metadataCache, room.chapterNotes?.[key], app.vault);
    const linked = new Set(matches.values());
    require('./outline-tree').renderTree(body, roots, matches, context, renderEntry);
    const remaining = material.files.filter(file => !linked.has(file));
    if (remaining.length) body.createEl('strong', { text: 'Chapter notes' });
    for (const file of remaining) renderEntry(body, { id: file.path, note: file.path, title: file.basename, file });
    return;
  }
  if (web) {
    const refresh = body.createEl('button', { text: 'Read table of contents' });
    refresh.onclick = () => explorer.run(() => refreshWebBook(explorer, room, material, openBook));
  }
  const expandedLectures = explorer.expandedLectures ||= new Set();
  function disclosure(group, row, id, render) {
    const marker = row.createSpan();
    row.prepend(marker);
    const container = group.createDiv({ cls: 'sh-lecture-container' });
    function update() {
      const open = expandedLectures.has(id);
      icon(marker, open ? 'chevron-down' : 'chevron-right');
      row.setAttribute('aria-expanded', String(open));
      container.hidden = !open;
      container.replaceChildren();
      if (open) render(container);
    }
    row.onclick = () => {
      if (expandedLectures.has(id)) expandedLectures.delete(id);
      else expandedLectures.add(id);
      update();
    };
    update();
  }
  if (course) {
    body.createEl('strong', { cls: 'sh-outline-section', text: 'Resources' });
    const resources = body.createDiv({ cls: 'sh-course-resources sh-lecture-materials' });
    require('./lecture-materials').courseResources(resources, context);
  }
  const entries = outlineFor(material);
  if (!entries.length) {
    const open = body.createEl('button', { text: material.parts ? 'Open full PDF' : 'Open book' });
    open.onclick = () => explorer.run(openBook);
  }
  let moduleId;
  let group = body;
  for (const item of entries) {
    if (item.moduleId && moduleId !== item.moduleId) {
      moduleId = item.moduleId;
      const moduleKey = key + '/' + moduleId;
      group = body.createEl('details');
      group.open = !room.collapsedModules?.includes(moduleKey);
      const summary = group.createEl('summary', { text: item.module });
      const glyph = summary.createSpan();
      icon(glyph, 'chevron-right');
      summary.prepend(glyph);
      summary.dataset.shakthiControl = moduleKey;
      group.ontoggle = event => {
        const target = event.currentTarget;
        if (!target.isConnected) return;
        const closed = new Set(room.collapsedModules);
        if (closed.has(moduleKey) === !target.open) return;
        if (target.open) closed.delete(moduleKey);
        else closed.add(moduleKey);
        room.collapsedModules = [...closed];
        explorer.run(() => store.save());
      };
    }
    renderEntry(group, item);
  }

  function renderEntry(group, item) {
    const note = item.note && app.vault.getAbstractFileByPath(item.note);
    const record = course ? material.lectures?.[item.id] : room.chapterStatus?.[item.id];
    const state = completed(record) ? 'Completed' : record?.ranges?.length || record?.visited ? 'In progress' : 'Unvisited';
    const label = [item.title, item.page && 'Page ' + item.page, item.unavailable && 'Unavailable', state, note && 'Has notes'].filter(Boolean).join(' · ');
    const row = group.createEl('button', { cls: 'sh-chapter sh-outline-item', attr: { title: label, 'aria-label': label } });
    row.dataset.shakthiControl = course ? key + '-' + item.id : 'chapter-' + key + item.id;
    if (explorer.currentChapter === row.dataset.shakthiControl) row.setAttribute('aria-current', 'true');
    const status = row.createSpan({ cls: 'sh-outline-status' });
    status.dataset.state = state;
    icon(status, completed(record) ? 'circle-check' : state === 'In progress' ? 'circle-play' : 'circle');
    row.createSpan({ cls: 'sh-outline-title', text: item.title + (item.unavailable ? ' · Unavailable' : '') });
    if (item.page) row.createSpan({ cls: 'sh-bookmark-page', text: String(item.page) });
    if (note) icon(row.createSpan({ cls: 'sh-outline-note' }), 'file-text');
    const write = () => createLectureNote(plugin, room, material, item);
    row.onclick = () => explorer.run(async () => {
      if (item.unavailable && !note) throw Error('Video unavailable. Your course index is unchanged.');
      if (course && !item.unavailable) {
        await layout.openWebsiteOrPdfInRightPane({ kind: 'web', id: material.id, title: item.title,
          startUrl: material.url, url: item.url, browser: material.browser }, room);
      }
      if (web && item.url) {
        const url = target(material.url, item.url);
        if (!url) throw Error('Invalid chapter link. Refresh the outline.');
        await layout.openWebsiteOrPdfInRightPane({ kind: 'web', id: material.value.id,
          startUrl: material.value.startUrl || material.value.url, url, title: item.title,
          browser: material.value.browser }, room);
      } else if (item.page) {
        await layout.openWebsiteOrPdfInRightPane({ kind: 'pdf', file: material.pdf,
          zoom: room.pdfStates?.[material.pdf]?.zoom, page: item.page, subpath: '#page=' + item.page }, room);
      } else if (!course) await openBook();
      if (plugin.getActiveClassroom() !== room) return;
      if (note || course) await layout.openNoteOrCanvasInLeftPane(note?.path || course.folder + '/Index.md');
      if (!course && !record?.visited) {
        (room.chapterStatus ||= {})[item.id] = { ...record, visited: true };
        await store.save();
      }
      explorer.currentChapter = row.dataset.shakthiControl;
      explorer.refresh(true);
    });
    if (course) {
      const play = row.onclick;
      disclosure(group, row, row.dataset.shakthiControl, parent =>
        require('./lecture-materials').materials(parent, context, item, play, write));
      library?.drag?.(row, { kind: 'lecture', site: material, lecture: item, title: item.title });
      library?.decorate?.(material, row, group, item);
      const prevDragOver = row.ondragover;
      const prevDrop = row.ondrop;
      row.ondragover = event => {
        const drag = explorer.libraryDrag;
        if (drag?.room === room && drag.item?.kind === 'topic' && event.altKey) {
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'link';
          row.dataset.linkHint = 'Set as lecture note';
          return;
        }
        prevDragOver?.(event);
      };
      row.ondrop = event => {
        const drag = explorer.libraryDrag;
        if (drag?.room === room && drag.item?.kind === 'topic' && event.altKey) {
          delete row.dataset.linkHint;
          event.preventDefault();
          event.stopPropagation();
          explorer.libraryDrag = null;
          explorer.run(() => require('./course').linkLectureNote(plugin, room, material, item, drag.item.path));
          return;
        }
        prevDrop?.(event);
      };
    }
    if (item.file) {
      const control = row.dataset.shakthiControl;
      library.decorate(material, row, item.page || item.url ? body : group, item.file);
      row.dataset.shakthiControl = control;
    } else if (!course && (item.url || item.page)) {
      const control = row.dataset.shakthiControl;
      const noteSlotKey = item.url || ('page:' + item.page);
      library?.decorate?.(material, row, body, { path: noteSlotKey });
      row.dataset.shakthiControl = control;
      const prevDragOver = row.ondragover;
      const prevDrop = row.ondrop;
      row.ondragover = event => {
        const drag = explorer.libraryDrag;
        if (drag?.room === room && drag.item?.kind === 'topic' && event.altKey) {
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'link';
          row.dataset.linkHint = 'Set as chapter note';
          return;
        }
        prevDragOver?.(event);
      };
      row.ondrop = event => {
        const drag = explorer.libraryDrag;
        if (drag?.room === room && drag.item?.kind === 'topic' && event.altKey) {
          delete row.dataset.linkHint;
          event.preventDefault();
          event.stopPropagation();
          explorer.libraryDrag = null;
          explorer.run(() => layout.enqueue(async () => {
            const map = { ...(room.chapterNotes?.[key] || {}), [noteSlotKey]: drag.item.path };
            room.chapterNotes = { ...room.chapterNotes, [key]: map };
            await store.save();
            explorer.refresh(true);
          }));
          return;
        }
        prevDrop?.(event);
      };
    }
    row.oncontextmenu = event => {
      event.preventDefault();
      event.stopPropagation();
      const menu = new Menu();
      const action = (title, glyph, fn) => menu.addItem(m => m.setTitle(title).setIcon(glyph).onClick(() => explorer.run(fn)));
      const pickExistingNote = choose => {
        const { FuzzySuggestModal } = require('obsidian');
        const files = app.vault.getMarkdownFiles?.() || app.vault.getFiles?.().filter(f => f.extension === 'md') || [];
        const picker = new class extends FuzzySuggestModal {
          getItems() { return files; }
          getItemText(file) { return file.path; }
          onChooseItem(file) { explorer.run(() => choose(file)); }
        }(app);
        picker.setPlaceholder('Choose a Markdown note to link');
        picker.open();
      };
      if (course) {
        if (!note) action('Create lecture note', 'file-plus', write);
        action('Link existing note…', 'file-symlink', () => pickExistingNote(file =>
          require('./course').linkLectureNote(plugin, room, material, item, file.path)));
        if (item.note) action('Unlink lecture note', 'unlink', () =>
          require('./course').linkLectureNote(plugin, room, material, item, null));
        if ((material.course.items || []).length > 1) {
          const allItems = material.course.items;
          const idx = allItems.indexOf(item);
          const pickTargetCourse = (ids, defaultTitle) => {
            const { FuzzySuggestModal } = require('obsidian');
            const otherCourses = (room.websites || []).filter(s => s.course && s !== material);
            const newOption = { isNew: true, label: `New course: "${defaultTitle}"…` };
            const choices = [newOption, ...otherCourses.map(s => ({ site: s, label: s.title || s.url }))];
            const picker = new class extends FuzzySuggestModal {
              getItems() { return choices; }
              getItemText(choice) { return choice.label; }
              onChooseItem(choice) {
                if (choice.isNew) {
                  explorer.promptSplitCourse(room, material, ids, defaultTitle);
                } else {
                  explorer.run(() => require('./course').splitCourseLectures(plugin, room, material, ids, choice.site));
                }
              }
            }(app);
            picker.setPlaceholder('Move lectures to course');
            picker.open();
          };
          action('Move lecture to course…', 'list-video', () => pickTargetCourse([item.id], item.title));
          if (idx > 0) {
            const fromHereIds = allItems.slice(idx).map(i => i.id);
            action(`Split from here into new course (${fromHereIds.length} lectures)…`, 'scissors', () =>
              explorer.promptSplitCourse(room, material, fromHereIds, material.title + ' · Part 2'));
          }
          if (idx > 0 && idx <= allItems.length - 1) {
            const aboveIds = allItems.slice(0, idx).map(i => i.id);
            action(`Split lectures above into new course (${aboveIds.length} lectures)…`, 'scissors', () =>
              explorer.promptSplitCourse(room, material, aboveIds, item.title));
          }
        }
      } else if (item.url || item.page) {
        const noteSlotKey = item.url || ('page:' + item.page);
        action('Link existing note…', 'file-symlink', () => pickExistingNote(file => layout.enqueue(async () => {
          const map = { ...(room.chapterNotes?.[key] || {}), [noteSlotKey]: file.path };
          room.chapterNotes = { ...room.chapterNotes, [key]: map };
          await store.save();
          explorer.refresh(true);
        })));
        if (room.chapterNotes?.[key]?.[noteSlotKey]) {
          action('Unlink chapter note', 'unlink', () => layout.enqueue(async () => {
            const map = { ...(room.chapterNotes?.[key] || {}) };
            delete map[noteSlotKey];
            room.chapterNotes = { ...room.chapterNotes, [key]: map };
            await store.save();
            explorer.refresh(true);
          }));
        }
      }
      const set = async override => {
        const map = course ? (material.lectures ||= {}) : (room.chapterStatus ||= {});
        map[item.id] = { ...map[item.id], override };
        await store.save();
        explorer.refresh(true);
      };
      action(completed(record) ? 'Mark incomplete' : 'Mark complete', 'circle-check', () => set(!completed(record)));
      if (course && record?.override != null) action('Resume automatic completion', 'rotate-ccw', () => set(null));
      item.outlineActions?.(action);
      menu.showAtMouseEvent(event);
    };
  }
}

module.exports = { outlineFor, renderOutline };

function naturalPartNumber(title) {
  const namesMatch = /\bNames?\s+0*(\d+)\b/i.exec(title);
  const partMatch = /\bPart\s+0*(\d+)\b/i.exec(title);
  if (/ஒரு பொக்கிஷம்/u.test(title) && partMatch) return -10 + Number(partMatch[1]);
  if (/\bIntroduction\b/i.test(title) && partMatch) return Number(partMatch[1]);
  if (partMatch) return Number(partMatch[1]);
  if (namesMatch) return 10 + Number(namesMatch[1]) / 10;
  return Number.MAX_SAFE_INTEGER;
}

function renderOrder(body, { explorer, room, material, icon }, draft) {
  const tools = body.createDiv({ cls: 'sh-book-actions sh-order-tools' });
  tools.createEl('strong', { text: 'Reorder lectures' });
  const sortParts = tools.createEl('button', { text: 'Sort by part #' });
  const reverse = tools.createEl('button', { text: 'Reverse' });
  const cancel = tools.createEl('button', { text: 'Cancel' });
  const done = tools.createEl('button', { text: 'Done', cls: 'mod-cta' });
  const titles = new Map(material.course.items.map(item => [item.id, item.title]));
  const list = body.createDiv({ cls: 'sh-order-list' });
  const { order } = draft;
  const close = () => {
    if (explorer.courseDraft !== draft) return;
    explorer.courseDraft = null;
    explorer.refresh(true);
  };
  cancel.onclick = close;
  done.onclick = () => explorer.run(async () => {
    draft.saving = true;
    draw();
    try {
      await require('./course').editCourse(explorer.plugin, room, material, draft);
      close();
    } finally {
      draft.saving = false;
      if (body.isConnected) explorer.refresh(true);
    }
  });
  sortParts.onclick = () => {
    order.sort((a, b) => naturalPartNumber(titles.get(a) || '') - naturalPartNumber(titles.get(b) || ''));
    draw();
  };
  reverse.onclick = () => { order.reverse(); draw(); };
  let dragging;
  function move(from, to) {
    if (draft.saving || from === to || to < 0 || to >= order.length) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    draw();
    list.children[to].querySelector('button').focus();
  }
  function draw() {
    sortParts.disabled = reverse.disabled = cancel.disabled = done.disabled = !!draft.saving;
    list.replaceChildren();
    order.forEach((id, i) => {
      const row = list.createDiv({ cls: 'sh-order-row' });
      const title = titles.get(id) || id;
      const handle = row.createEl('button', { attr: {
        'aria-label': 'Move ' + title + ', ' + (i + 1) + ' of ' + order.length,
        title: 'Drag or use the up and down arrow keys'
      } });
      handle.disabled = !!draft.saving;
      handle.draggable = !draft.saving;
      handle.dataset.shakthiControl = 'move-' + material.id + id;
      icon(handle.createSpan(), 'grip-vertical');
      row.createSpan({ text: title });
      handle.onkeydown = event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(i, i + (event.key === 'ArrowUp' ? -1 : 1));
      };
      handle.ondragstart = event => {
        dragging = i;
        event.dataTransfer.setData('text/plain', title);
        event.dataTransfer.effectAllowed = 'move';
      };
      handle.ondragend = () => { dragging = undefined; list.querySelector('[data-drop]')?.removeAttribute('data-drop'); };
      row.ondragover = event => {
        if (dragging == null) return;
        event.preventDefault();
        event.stopPropagation();
        row.dataset.drop = dragging < i ? 'after' : 'before';
      };
      row.ondragleave = event => { if (!row.contains(event.relatedTarget)) delete row.dataset.drop; };
      row.ondrop = event => {
        if (dragging == null) return;
        event.preventDefault();
        event.stopPropagation();
        const from = dragging;
        dragging = undefined;
        delete row.dataset.drop;
        move(from, i);
      };
    });
  }
  draw();
}
