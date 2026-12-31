const { showHints } = require('./drop-hints');
const { sourceInfo } = require('./book-notes');
const { topicDialog } = require('./topics');
const { excluded, isDone } = require('./materials');

function libraryFor(explorer, room, active) {
  const { app, bookNotes, layout, store } = explorer.plugin;
  const sources = new Map();
  for (const value of [...active.websites, ...active.pdfPaths]) {
    if (value?.course) continue;
    try {
      const info = sourceInfo(value);
      const isVideoOrLink = Boolean(info.video || value.asLink);
      if (!sources.has(info.key)) sources.set(info.key, { ...info, video: isVideoOrLink, value, label: value.title || info.name });
    } catch { /* Unrecognized bookmarks remain accessible in the material list. */ }
  }
  const roots = [...sources.values()].filter(s => !s.video && !sources.has(room.supplements?.[s.key]));
  const { chapterLibrary, organize } = require('./pdf-chapters');
  const { children, notes } = chapterLibrary(room, active, roots);
  const books = roots.filter(book => !children.has(book.pdf));
  const topicPaths = active.notePaths.filter(path => !notes.has(path) && /\.md$/i.test(path));
  const folders = new Set();
  const topics = new Map(active.notePaths.map(path => [path, []]));
  const chapters = new Map();
  for (const book of books) {
    book.folder = bookNotes.folder(book, room);
    book.extras = [...sources.values()].filter(s => room.supplements?.[s.key] === book.key);
    if (book.pdf) book.organize = target => {
      const own = room.pdfChapters?.[book.pdf] || [];
      const pdf = roots.filter(other => other.pdf && other !== book && !other.parts &&
        (!children.has(other.pdf) || own.some(part => part.pdf === other.pdf)) &&
        !Object.values(room.supplements || {}).includes(other.key) && !bookNotes.folder(other, room))
        .map(other => other.pdf);
      const note = active.notePaths.filter(path => /\.md$/i.test(path) && (!notes.has(path) || own.some(part => part.note === path)));
      organize(explorer, room, book, { pdf, note }, change, target);
    };
    book.files = bookNotes.chapters(book.folder).filter(f => !excluded(room, f.path) && !topics.has(f.path));
    if (book.folder) folders.add(book.folder);
    for (const file of book.files) {
      const cache = app.metadataCache.getFileCache(file);
      const links = new Map();
      for (const kind of ['links', 'embeds']) {
        for (const ref of cache?.[kind] || []) {
          const path = app.metadataCache.getFirstLinkpathDest(ref.link.split('#')[0], file.path)?.path;
          if (topics.has(path)) links.set(path, kind === 'embeds' ? 'Embedded' : 'Linked');
        }
      }
      chapters.set(file.path, links);
      for (const [path, type] of links) topics.get(path).push({ book, file, type });
    }
    for (const [slotKey, notePath] of Object.entries(room.chapterNotes?.[book.key] || {})) {
      const noteFile = app?.vault?.getAbstractFileByPath?.(notePath);
      if (!noteFile || !app?.metadataCache) continue;
      const cache = app.metadataCache.getFileCache(noteFile);
      const links = chapters.get(slotKey) || new Map();
      for (const kind of ['links', 'embeds']) {
        for (const ref of cache?.[kind] || []) {
          const path = app.metadataCache.getFirstLinkpathDest(ref.link.split('#')[0], noteFile.path)?.path;
          if (topics.has(path)) links.set(path, kind === 'embeds' ? 'Embedded' : 'Linked');
        }
      }
      chapters.set(slotKey, links);
      for (const [path, type] of links) {
        if (!topics.get(path).some(x => x.book === book && x.file?.path === slotKey)) {
          topics.get(path).push({ book, file: { path: slotKey, basename: noteFile.basename || slotKey }, type });
        }
      }
    }
    for (const link of room.topicLinks || []) {
      if (link.book !== book.key || !topics.has(link.topic)) continue;
      let file = book.files.find(f => f.path === link.chapter);
      if (link.chapter && !file) {
        if (/^(https?:|page:)/.test(link.chapter)) file = { path: link.chapter, basename: link.chapter.split('/').pop() };
        else continue;
      }
      if (file && chapters.get(file.path)?.has(link.topic)) continue;
      if (file) {
        if (!chapters.has(file.path)) chapters.set(file.path, new Map());
        chapters.get(file.path).set(link.topic, 'Linked');
      }
      topics.get(link.topic).push({ book, file, type: 'Linked', link });
    }
  }
  const courses = active.websites.filter(site => site.course);
  const lectureTopics = new Map();
  for (const site of courses) {
    const courseKey = 'course:' + site.id;
    const courseObj = { key: courseKey, label: site.title || site.url, course: true, site };
    for (const item of site.course.items || []) {
      const lectKey = courseKey + ':' + item.id;
      const links = new Map();
      const noteFile = item.note && app?.vault?.getAbstractFileByPath?.(item.note);
      if (noteFile && app?.metadataCache) {
        const cache = app.metadataCache.getFileCache(noteFile);
        for (const kind of ['links', 'embeds']) {
          for (const ref of cache?.[kind] || []) {
            const path = app.metadataCache.getFirstLinkpathDest(ref.link.split('#')[0], noteFile.path)?.path;
            if (topics.has(path)) links.set(path, kind === 'embeds' ? 'Embedded' : 'Linked');
          }
        }
      }
      lectureTopics.set(lectKey, links);
      for (const [path, type] of links) {
        topics.get(path).push({ book: courseObj, file: { path: item.id, basename: item.title }, type });
      }
    }
    for (const link of room.topicLinks || []) {
      if (link.book !== courseKey || !topics.has(link.topic)) continue;
      const item = link.chapter && (site.course.items || []).find(i => i.id === link.chapter || i.note === link.chapter);
      if (link.chapter && !item) continue;
      const lectKey = item && (courseKey + ':' + item.id);
      if (lectKey && lectureTopics.get(lectKey)?.has(link.topic)) continue;
      if (lectKey) lectureTopics.get(lectKey)?.set(link.topic, 'Linked');
      topics.get(link.topic).push({
        book: courseObj,
        file: item ? { path: item.id, basename: item.title } : null,
        type: 'Linked',
        link,
      });
    }
  }
  const run = fn => explorer.run(fn);
  function change(values) {
    return layout.enqueue(async () => {
      if (store.getClassroom(room.id) !== room || explorer.plugin.getActiveClassroom() !== room)
        throw Error('The classroom changed. Try again.');
      if (typeof values === 'function') values = values();
      const previous = Object.fromEntries(Object.keys(values).map(k => [k, room[k]]));
      Object.assign(room, values);
      try { await store.save(); } catch (error) { Object.assign(room, previous); throw error; }
      explorer.refresh(true);
    });
  }
  function attach(item, book, chapter) {
    if (item.kind === 'folder') {
      if (book.course) {
        if (book.course.provider === 'coursera') return require('./course').linkNotes(explorer.plugin, room, book, item.path);
        return;
      }
      if (book.folder && book.folder !== item.path) throw Error('Unlink the current chapter folder first.');
      if (!app.vault.getAbstractFileByPath(item.path)?.children) throw Error('Folder unavailable.');
      return change({ chapterDirs: { ...room.chapterDirs, [book.key]: item.path } });
    }
    if (item.kind === 'topic') {
      const links = room.topicLinks || [];
      if (!topics.has(item.path)) throw Error('The topic is no longer available.');
      const targetKey = book.course ? 'course:' + book.id : book.key;
      if (topics.get(item.path).some(x => x.book.key === targetKey && x.file?.path === chapter)) return;
      return change(() => {
        const prevLinks = room.topicLinks;
        explorer.lastEdit = {
          rooms: [room],
          message: 'Linked topic to ' + (book.label || book.title),
          undo: () => { room.topicLinks = prevLinks; },
        };
        return { topicLinks: [...links, { topic: item.path, book: targetKey, chapter }] };
      });
    }
    if (book.course) {
      if (!item.key) return;
      return require('./course').addMaterial(
        explorer.plugin, room, book, null, item.pdf ? 'Reading' : 'Notes', item.label || item.name, '', null, item.key
      );
    }
    if (item.key === book.key) return;
    if (item.parts || item.extras?.length || (item.folder && book.folder && item.folder !== book.folder))
      throw Error('Unlink this book’s supplements or separate chapter folder first.');
    const update = { supplements: { ...room.supplements, [item.key]: book.key } };
    if (item.folder && !book.folder) update.chapterDirs = { ...room.chapterDirs, [book.key]: item.folder };
    return change(() => {
      const prevSupplements = room.supplements;
      const prevDirs = room.chapterDirs;
      explorer.lastEdit = {
        rooms: [room],
        message: 'Linked to ' + book.label,
        undo: () => { room.supplements = prevSupplements; room.chapterDirs = prevDirs; },
      };
      return update;
    });
  }
  function drag(el, item) {
    el.draggable = true;
    el.ondragstart = event => {
      event.stopPropagation();
      explorer.libraryDrag = { room, item };
      const panelEl = el.closest?.('.shakthi-classroom-panel');
      panelEl?.classList?.add('sh-dragging');
      const tray = panelEl?.querySelector?.('.sh-drop-tray');
      if (tray) tray.hidden = !item.field;
      showHints(panelEl, el, event);
      event.dataTransfer?.setData('application/x-shakthi-link', room.id);
      // Book and chapter targets link, while classroom targets move or copy.
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'all';
    };
    el.ondragend = () => {
      explorer.libraryDrag = null;
      const panelEl = el.closest?.('.shakthi-classroom-panel');
      panelEl?.classList?.remove('sh-dragging');
      const tray = panelEl?.querySelector?.('.sh-drop-tray');
      if (tray) tray.hidden = true;
    };
  }
  function target(el, book, chapter, optionLabel) {
    const targetKey = book.course ? 'course:' + book.id : book.key;
    const accept = () => {
      const drag = explorer.libraryDrag;
      if (drag?.room !== room || !drag.item || drag.item.key === targetKey) return false;
      if (drag.item.kind === 'lecture') return Boolean(book.course && !chapter && drag.item.site !== book);
      if (drag.item.kind === 'topic') {
        return !topics.get(drag.item.path)?.some(ref => ref.book.key === targetKey && ref.file?.path === chapter);
      }
      if (chapter) return false;
      if (book.course) {
        if (drag.item.kind === 'folder') return book.course.provider === 'coursera';
        return Boolean(drag.item.key && !drag.item.course);
      }
      const item = drag.item;
      if (item.kind === 'folder') return !book.folder;
      return Boolean(item.key && !item.course && !item.parts && !item.extras?.length &&
        (!item.folder || !book.folder || item.folder === book.folder) &&
        room.supplements?.[item.key] !== book.key);
    };
    function describe(option) {
      if (option && optionLabel && explorer.libraryDrag?.room === room &&
          explorer.libraryDrag.item.kind === 'topic') return optionLabel;
      if (!accept()) return;
      const { item } = explorer.libraryDrag;
      if (item.kind === 'lecture') return 'Move lecture';
      if (chapter) {
        return book.course ? 'Link to lecture' : 'Link to chapter';
      }
      if (item.kind === 'folder') return book.course ? 'Link lecture notes' : 'Link chapter folder';
      if (item.kind === 'topic') return book.course ? 'Link to course' : 'Link to book';
      return book.course ? 'Add to course resources' : 'Add as resource';
    }
    el.shDropHint = describe;
    el.ondragover = event => {
      const label = describe(event.altKey);
      if (!label) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = explorer.libraryDrag.item.kind === 'lecture' ? 'move' : 'link';
      el.dataset.linkHint = label;
    };
    el.ondragleave = event => {
      if (event?.relatedTarget && el.contains?.(event.relatedTarget)) return;
      delete el.dataset.linkHint;
    };
    el.ondrop = event => {
      delete el.dataset.linkHint;
      if (!accept()) return;
      event.preventDefault();
      event.stopPropagation();
      const { item } = explorer.libraryDrag;
      explorer.libraryDrag = null;
      el.closest?.('.shakthi-classroom-panel')?.classList?.remove('sh-dragging');
      if (item.kind === 'lecture') {
        run(() => require('./course').splitCourseLectures(explorer.plugin, room, item.site, [item.lecture.id], book));
        return;
      }
      run(() => attach(item, book, chapter));
    };
  }
  function sectionTarget(el, groupTitle) {
    const accept = () => {
      const drag = explorer.libraryDrag;
      if (drag?.room !== room || !drag.item) return null;
      const { item } = drag;
      const val = item.value;
      if (groupTitle === 'Done') {
        if (!item.field || isDone(room, val)) return null;
        return { hint: 'Mark as done', act: () => explorer.changeMaterial(room, item.field, val, 'done') };
      }
      if (item.field && isDone(room, val)) {
        return { hint: 'Restore to classroom', act: () => explorer.changeMaterial(room, item.field, val, 'restore') };
      }
      if (groupTitle === 'Books') {
        if (room.supplements?.[item.key] && !item.video) {
          return {
            hint: 'Promote to Books',
            act: () => change(() => {
              const prev = room.supplements;
              const supplements = { ...prev };
              delete supplements[item.key];
              explorer.lastEdit = {
                rooms: [room],
                message: 'Moved to Books · ' + (item.title || item.label),
                undo: () => { room.supplements = prev; },
              };
              return { supplements };
            }),
          };
        }
        if (item.field === 'websites' && val?.asLink && !sourceInfo(val).video) {
          return {
            hint: 'Show in Books',
            act: () => layout.enqueue(async () => {
              delete val.asLink;
              explorer.lastEdit = {
                rooms: [room],
                message: 'Moved to Books · ' + (val.title || val.url),
                undo: () => { val.asLink = true; },
              };
              await store.save();
              explorer.refresh(true);
            }),
          };
        }
      }
      if (groupTitle === 'Video and links') {
        if (room.supplements?.[item.key]) {
          return {
            hint: 'Move to Video and links',
            act: () => layout.enqueue(async () => {
              const prevSupps = room.supplements;
              const wasLink = val?.asLink;
              const supplements = { ...prevSupps };
              delete supplements[item.key];
              room.supplements = supplements;
              if (item.field === 'websites' && val && !sourceInfo(val).video) val.asLink = true;
              explorer.lastEdit = {
                rooms: [room],
                message: 'Moved to Video and links · ' + (item.title || item.label),
                undo: () => {
                  room.supplements = prevSupps;
                  if (val) {
                    if (wasLink) val.asLink = true;
                    else delete val.asLink;
                  }
                },
              };
              await store.save();
              explorer.refresh(true);
            }),
          };
        }
        if (item.field === 'websites' && val && !val.course && !val.asLink && !item.extras?.length && !item.folder) {
          return {
            hint: 'Move to Video and links',
            act: () => layout.enqueue(async () => {
              val.asLink = true;
              explorer.lastEdit = {
                rooms: [room],
                message: 'Moved to Video and links · ' + (val.title || val.url),
                undo: () => { delete val.asLink; },
              };
              await store.save();
              explorer.refresh(true);
            }),
          };
        }
      }
      if (groupTitle === 'Courses') {
        if (item.kind === 'lecture' && item.site?.course?.items?.length > 1) {
          return {
            hint: 'Split into new course',
            act: () => require('./course').splitCourseLectures(
              explorer.plugin, room, item.site, [item.lecture.id], item.lecture.title
            ),
          };
        }
        if (item.field === 'websites' && val && !val.course) {
          const rawUrl = val.startUrl || val.url;
          if (require('./course').playlistId(rawUrl) || require('./coursera').courseraSlug(rawUrl)) {
            return {
              hint: 'Import as course',
              act: async () => {
                await require('./course').importCourse(explorer.plugin, room, rawUrl, val.title, val.browser);
                const idx = room.websites.indexOf(val);
                if (idx >= 0) room.websites.splice(idx, 1);
                await store.save();
                explorer.refresh(true);
              },
            };
          }
        }
      }
      if (groupTitle === 'Folders' && item.kind === 'folder' && isBookFolder(item.path)) {
        return {
          hint: 'Unlink from book',
          act: () => change(() => {
            const prevDirs = room.chapterDirs;
            const chapterDirs = { ...prevDirs };
            for (const [k, v] of Object.entries(chapterDirs)) {
              if (v === item.path) delete chapterDirs[k];
            }
            explorer.lastEdit = {
              rooms: [room],
              message: 'Unlinked folder · ' + item.path.split('/').pop(),
              undo: () => { room.chapterDirs = prevDirs; },
            };
            return { chapterDirs };
          }),
        };
      }
      return null;
    };
    el.shDropHint = () => accept()?.hint;
    el.ondragover = event => {
      const match = accept();
      if (!match) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      el.dataset.linkHint = match.hint;
    };
    el.ondragleave = event => {
      if (event?.relatedTarget && el.contains?.(event.relatedTarget)) return;
      delete el.dataset.linkHint;
    };
    el.ondrop = event => {
      delete el.dataset.linkHint;
      const match = accept();
      if (!match) return;
      event.preventDefault();
      event.stopPropagation();
      explorer.libraryDrag = null;
      el.closest?.('.shakthi-classroom-panel')?.classList?.remove('sh-dragging');
      explorer.closedGroups?.delete(groupTitle);
      run(match.act);
    };
  }
  function pick(items, label, choose) {
    const { FuzzySuggestModal } = require('obsidian');
    const picker = new class extends FuzzySuggestModal {
      getItems() { return items; }
      getItemText(item) { return item.label; }
      onChooseItem(item) { run(() => choose(item)); }
    }(app);
    picker.setPlaceholder(label);
    picker.open();
  }
  function addSupplement(book) {
    const choices = [...sources.values()].filter(s => s !== book && room.supplements?.[s.key] !== book.key && !s.parts && !s.extras?.length);
    if (!choices.length) throw Error('Use Add material to add a PDF, video, or website first.');
    pick(choices, 'Choose a resource', b => attach(b, book));
  }
  function actions(add, item) {
    if (!item) return;
    if (item.kind) {
      add('Link to book…', 'link', () => pick(books, 'Choose a book', book => attach(item, book)));
      if (item.kind === 'topic') {
        const choices = books.flatMap(book => book.files.map(file => ({ book, file, label: book.label + ' / ' + file.basename })));
        add('Link to chapter…', 'link', () => pick(choices, 'Choose a chapter', x => attach(item, x.book, x.file.path)));
        if (courses.length) {
          add('Link to course…', 'list-video', () => pick(
            courses.map(site => ({ ...site, label: site.title || site.url })),
            'Choose a course', site => attach(item, site)));
          const lectureChoices = courses.flatMap(site => (site.course.items || []).map(lect => ({
            site, lect, label: (site.title || site.url) + ' / ' + lect.title,
          })));
          if (lectureChoices.length) {
            add('Link to lecture…', 'list-video', () => pick(
              lectureChoices, 'Choose a lecture', x => attach(item, x.site, x.lect.id)));
          }
        }
        for (const { book, file, link } of topics.get(item.path).filter(x => x.link))
          add('Unlink ' + book.label + (file ? ' / ' + file.basename : ''), 'unlink',
            () => run(() => change({ topicLinks: room.topicLinks.filter(x => x !== link) })));
      }
    } else if (!books.includes(item)) {
      if (sources.has(room.supplements?.[item.key])) {
        add('Unlink resource', 'unlink', () => run(() => {
          const supplements = { ...room.supplements };
          delete supplements[item.key];
          return change({ supplements });
        }));
      } else {
        if (item.video && courses.length) add('Add to course…', 'list-video', () => pick(
          courses.flatMap(site => site.course.resources?.some(resource => resource.ref === item.key) ? [] : [{ site, label: site.title || site.url }]),
          'Choose a course', ({ site }) => require('./course').addMaterial(
            explorer.plugin, room, site, null, 'Notes', item.label, '', null, item.key)));
        if (books.length) add('Link to book…', 'link', () => pick(books, 'Choose a book', book => attach(item, book)));
        if (item.value && typeof item.value === 'object' && !sourceInfo(item.value).video) {
          add('Show in Books', 'book-open', () => run(() => layout.enqueue(async () => {
            delete item.value.asLink;
            await store.save();
            explorer.refresh(true);
          })));
        }
      }
    } else {
      if (item.organize) add('Organize as chapters…', 'list-ordered', () => item.organize());
      add('Add resource…', 'plus', () => run(() => addSupplement(item)));
      if (item.folder) add('Unlink chapter folder', 'unlink', () => run(() =>
        change({ chapterDirs: { ...room.chapterDirs, [item.key]: null } })));
      else add('Link chapter folder…', 'folder', () => pick(active.folderPaths.map(path => ({ path, label: path, kind: 'folder' })),
        'Choose a classroom folder', folder => attach(folder, item)));
      if (item.value && typeof item.value === 'object' && !item.extras?.length && !item.folder) {
        add('Move to Video and links', 'globe', () => run(() => layout.enqueue(async () => {
          item.value.asLink = true;
          await store.save();
          explorer.refresh(true);
        })));
      }
    }
  }
  function open(parent, path, label, cls) {
    const el = parent.createEl('button', { cls, text: label });
    el.onclick = () => run(() => layout.openNoteOrCanvasInLeftPane(path));
    return el;
  }
  function decorate(book, el, panel, file, optionLabel) {
    if (book.course) {
      target(el, book, file.id, 'Set as lecture note');
      const lectKey = 'course:' + book.id + ':' + file.id;
      for (const [path, type] of lectureTopics.get(lectKey) || [])
        open(panel, path, path.split('/').pop().slice(0, -3) + ' · ' + type, 'sh-linked-topic');
      return;
    }
    el.dataset.shakthiControl = 'chapter-' + book.key + file.path;
    target(el, book, file.path, optionLabel);
    for (const [path, type] of chapters.get(file.path) || [])
      open(panel, path, path.split('/').pop().slice(0, -3) + ' · ' + type, 'sh-linked-topic');
  }
  function topicRow(parent, path, row) {
    const refs = topics.get(path);
    const bookKeys = new Set(refs.filter(x => !x.book.course).map(x => x.book.key));
    const courseKeys = new Set(refs.filter(x => x.book.course).map(x => x.book.key));
    const bCount = bookKeys.size;
    const cCount = courseKeys.size;
    const meta = cCount && bCount
      ? `${bCount} ${bCount === 1 ? 'book' : 'books'} · ${cCount} ${cCount === 1 ? 'course' : 'courses'}`
      : cCount
        ? `${cCount} ${cCount === 1 ? 'course' : 'courses'}`
        : `${bCount} ${bCount === 1 ? 'book' : 'books'}`;
    const title = path.split('/').pop().slice(0, -3);
    const button = row(parent, 'network', title, meta,
      () => layout.openNoteOrCanvasInLeftPane(path), 'notePaths', path);
    button.dataset.shakthiControl = 'topic-' + path;
    if (refs.length) button.title = refs.map(({ book, file }) =>
      file ? book.label + ' / ' + file.basename : book.label).join('\n');
  }
  function isBookFolder(path) {
    for (const folder of folders) {
      if (path === folder || path.startsWith(folder + '/')) return true;
    }
    return false;
  }
  return { books, topicPaths, sources, folders, isBookFolder, topics, drag, target, sectionTarget, actions, addSupplement, decorate, topicRow,
    createTopic: () => topicDialog(explorer.plugin, room) };
}
module.exports = { libraryFor };
