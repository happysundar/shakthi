const { localDateKey } = require('./history');

const ROOT = '📚 Book Notes';

function filename(value) {
  const name = String(value || '').normalize('NFC').replace(/\.md$/i, '')
    .replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (!name || name.startsWith('.')) throw new Error('Enter a valid name.');
  if (Buffer.byteLength(name) > 240) throw new Error('Choose a shorter name.');
  return name;
}

function sourceInfo(value) {
  if (typeof value === 'string') {
    const name = value.split('/').pop().replace(/\.pdf$/i, '').replaceAll('_', ' ');
    return { key: 'pdf:' + value, name, pdf: value };
  }
  const original = value.startUrl || value.url;
  const url = new URL(original);
  const host = url.hostname;
  let name = value.title || host;
  let video = false;
  let originKey = null;
  const oreilly = url.pathname.match(/^\/library\/view\/([^/]+)\/([^/]+)/);
  const manning = url.pathname.match(/^\/books?\/([^/]+)/);
  const course = url.pathname.match(/^\/learn\/([^/]+)/);
  if (/(^|\.)oreilly\.com$/.test(host) && oreilly) {
    url.href = `https://learning.oreilly.com/library/view/${oreilly[1]}/${oreilly[2]}/`;
    name = name.split(/\s+\|\s+/).at(-1);
  } else if (/(^|\.)manning\.com$/.test(host) && manning) {
    url.href = `https://livebook.manning.com/book/${manning[1]}`;
  } else if (/(^|\.)coursera\.org$/.test(host) && course) {
    url.href = `https://www.coursera.org/learn/${course[1]}`;
    video = true;
  } else if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') {
    const list = url.searchParams.get('list');
    const id = host === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v');
    if (list) url.href = 'https://www.youtube.com/playlist?list=' + encodeURIComponent(list);
    else if (id) url.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);
    video = true;
  } else {
    originKey = 'web:' + url.origin + '/';
    url.search = '';
    url.hash = '';
    url.href = url.origin + (url.pathname.replace(/\/+$/, '') || '/');
  }
  return { key: 'web:' + url.href, ...(originKey && { originKey }), name, url: url.href, original, video };
}

function webLink(label, url) {
  if (!require('./webview').studyUrl(url)) throw new Error('Use a study URL without sign-in details.');
  return `[${label}](<${new URL(url).href}>)`;
}

function noteLink(path, label) {
  return `[[${path.replace(/\.md$/i, '')}|${label}]]`;
}

function indexContent(text, source, notes, indexPath, cache) {
  const links = source.pdf ? [noteLink(source.pdf, 'Open PDF')] : [webLink('Open source', source.url)];
  if (source.original && source.original !== source.url) links.push(webLink('Original bookmark', source.original));
  const additions = links.filter(link => !text.includes(link));
  const linked = new Set();
  for (const match of text.matchAll(/!?\[\[([^|#\]]+)[^\]]*\]\]|\[[^\]]*\]\(([^)]+)\)/g)) {
    const dest = match[1] || match[2].replace(/^<|>$/g, '');
    if (/^https?:/i.test(dest)) continue;
    linked.add(cache?.getFirstLinkpathDest?.(dest, indexPath)?.path || dest.replace(/\.md$/i, '') + '.md');
  }
  const missing = notes.filter(file => !linked.has(file.path))
    .map(file => '- ' + noteLink(file.path, file.basename));
  if (!additions.length && !missing.length) return text;
  const heading = /^## Notes[ \t]*$/m.exec(text);
  const before = heading ? text.slice(0, heading.index) : text;
  let section = heading ? text.slice(heading.index) : '## Notes\n\n';
  if (missing.length) {
    const next = section.search(/\n#{1,2} /);
    const end = next < 0 ? section.length : next + 1;
    const current = section.slice(0, end);
    section = current + (current.endsWith('\n') ? '' : '\n') + missing.join('\n') + '\n' +
      (next < 0 ? '' : '\n' + section.slice(end));
  }
  return before + (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') +
    (additions.length ? additions.join('\n\n') + '\n\n' : '') + section;
}

class BookNotes {
  constructor(plugin) {
    this.plugin = plugin;
    this.edited = new Map();
    this.queue = Promise.resolve();
  }

  chapterFolders(room) {
    return [...new Set([...room.websites, ...room.pdfPaths].map(value => {
      try { return this.folder(sourceInfo(value), room); } catch { return null; }
    }).filter(Boolean))];
  }

  resolveKey(source, room = this.plugin.getActiveClassroom?.()) {
    const key = room?.supplements?.[source.key] || source.key;
    const dirs = room?.chapterDirs || {};
    const globalDirs = this.plugin.store?.data?.bookFolders || {};
    if (Object.hasOwn(dirs, key) || Object.hasOwn(globalDirs, key)) return key;
    if (!source.originKey) return key;
    const sameOriginSites = (room?.websites || []).filter(site => {
      try { return !site.course && sourceInfo(site).originKey === source.originKey; } catch { return false; }
    });
    if (sameOriginSites.length <= 1) {
      if (Object.hasOwn(dirs, source.originKey) || Object.hasOwn(globalDirs, source.originKey)) return source.originKey;
      const match = Object.keys(dirs).find(k => k.startsWith(source.originKey) && dirs[k]);
      if (match && !sameOriginSites.some(site => sourceInfo(site).key === key)) return match;
    }
    return key;
  }

  folder(source, room = this.plugin.getActiveClassroom?.()) {
    const key = this.resolveKey(source, room);
    const path = Object.hasOwn(room?.chapterDirs || {}, key)
      ? room.chapterDirs[key] : this.plugin.store.data.bookFolders?.[key];
    return path &&
      this.plugin.app.vault.getAbstractFileByPath(path)?.children ? path : null;
  }

  indexPath(folder) {
    const children = this.plugin.app.vault.getAbstractFileByPath(folder)?.children || [];
    return children.find(file => /^index\.md$/i.test(file.name))?.path ||
      children.find(file => /^index\.md\.md$/i.test(file.name))?.path || folder + '/index.md';
  }

  chapters(folder) {
    if (!folder) return [];
    const index = this.indexPath(folder);
    const files = [];
    const visit = node => {
      for (const file of node?.children || []) {
        if (file.children) visit(file);
        else if (/\.md$/i.test(file.name) && file.path !== index && !/^index\.md\.md$/i.test(file.name)) files.push(file);
      }
    };
    visit(this.plugin.app.vault.getAbstractFileByPath(folder));
    return files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  }

  suggestedChapterTitle(url, pageTitle, bookName) {
    let text = String(pageTitle || '').trim();
    text = text.replace(/\s*[·|—-]\s*(?:Manning|O'Reilly|LiveBook|Coursera|YouTube).*$/i, '').trim();
    if (bookName && text.toLowerCase().endsWith(bookName.toLowerCase())) {
      text = text.slice(0, text.length - bookName.length).replace(/[\s·|—-]+$/, '').trim();
    }
    const chNum = /(?:^|\/)(?:ch(?:apter)?[-_ ]?0*(\d+))(?:[./#?]|$)/i.exec(String(url || ''))?.[1] ||
      /^\s*(\d+)\s+[A-Za-z]/.exec(text)?.[1];
    if (/^\d+\s+/.test(text)) text = 'Chapter ' + text;
    else if (chNum && text && !/^chapter\s+\d+/i.test(text)) text = `Chapter ${chNum} - ${text}`;
    else if (chNum && !text) text = `Chapter ${chNum}`;
    try { return text ? filename(text) : null; } catch { return null; }
  }

  matchChapterNote(folder, suggested, url) {
    const list = this.chapters(folder);
    if (!list.length) return null;
    const chNum = /(?:^|\/)(?:ch(?:apter)?[-_ ]?0*(\d+))(?:[./#?]|$)/i.exec(String(url || ''))?.[1] ||
      /^Chapter\s+0*(\d+)\b/i.exec(String(suggested || ''))?.[1];
    if (suggested) {
      const lower = suggested.toLowerCase();
      const exact = list.find(file => file.basename.toLowerCase() === lower);
      if (exact) return exact;
    }
    if (chNum) {
      const re = new RegExp(`^chapter\\s+0*${chNum}(?:\\b|\\D)`, 'i');
      const byNum = list.find(file => re.test(file.basename));
      if (byNum) return byNum;
    }
    return null;
  }

  async open(room, value, folderName, chapterName) {
    const work = this.queue.then(() => this.create(room, value, folderName, chapterName));
    this.queue = work.catch(() => {});
    const path = await work;
    return this.plugin.layout.openNoteOrCanvasInLeftPane(path);
  }

  async readingLink(room, source, value) {
    const { app, layout, memory, webviewManager } = this.plugin;
    const active = app.workspace?.activeLeaf;
    const leaves = new Set([active, ...(layout.rootLeaves?.() || [])]);
    if (source.pdf) {
      let page = room.pdfStates?.[source.pdf]?.page;
      for (const leaf of leaves) {
        if (leaf?.view?.file?.path !== source.pdf) continue;
        page = memory.capturePdfLeafState(leaf)?.page || page;
        break;
      }
      return noteLink(source.pdf + (page ? '#page=' + page : ''), page ? `Page ${page}` : 'Open PDF');
    }
    const { studyUrl, isSameBookOrCourse } = require('./webview');
    for (const leaf of leaves) {
      const view = leaf?.view;
      if (!['webviewer', 'shakthi-web-view'].includes(view?.getViewType?.())) continue;
      const reader = webviewManager.readerFor(view);
      if (!reader.ready || reader.closed || reader.failed || reader.httpError) continue;
      const url = reader.currentUrl();
      if (!studyUrl(url)) continue;
      const playlist = source.url.startsWith('https://www.youtube.com/playlist?');
      if (playlist ? sourceInfo({ url }).key !== source.key : !isSameBookOrCourse(source.original, url)) continue;
      return memory.webReference(reader);
    }
    return webLink('Open reading location', value.resumeUrl || source.original);
  }

  async create(room, value, folderName, chapterName) {
    const { app, store, explorer } = this.plugin;
    const { vault } = app;
    if (store.getClassroom(room.id) !== room) throw new Error('Classroom changed. Try again.');
    const source = sourceInfo(value);
    const folder = this.folder(source, room) || ROOT + '/' + filename(folderName);
    const title = chapterName == null ? null : filename(chapterName);
    if (title && /^index(?:\.md)?$/i.test(title)) throw new Error('Choose a title other than Index.');
    const today = localDateKey(new Date());
    const path = title && `${folder}/${title}.md`;
    if (!source.pdf) webLink('Original bookmark', source.original);
    const ref = path && !vault.getAbstractFileByPath(path) ? await this.readingLink(room, source, value) : null;
    for (const dir of [ROOT, folder]) {
      const node = vault.getAbstractFileByPath(dir);
      if (!node) await vault.createFolder(dir);
      else if (!node.children) throw new Error(`${dir} is not a folder.`);
    }
    const indexPath = this.indexPath(folder);
    let index = vault.getAbstractFileByPath(indexPath);
    if (!index) index = await vault.create(indexPath, `---\ncreated: ${today}\n---\n\n# ${folder.split('/').pop()}\n`);
    if (ref && !vault.getAbstractFileByPath(path)) {
      const header = `---\ncreated: ${today}\nshakthi-note: true\nstudy-dates: []\n---`;
      await vault.create(path, `${header}\n\n# ${title}\n\n${noteLink(indexPath, 'Index')} · ${ref}\n\n`);
    }
    const notes = this.chapters(folder);
    const update = text => indexContent(text, source, notes, indexPath, app.metadataCache);
    const text = await vault.cachedRead(index);
    if (update(text) !== text) await vault.process(index, update);
    const targetKey = this.resolveKey(source, room);
    (room.chapterDirs ||= {})[targetKey] = folder;
    if (!room.folderPaths.includes(folder)) room.folderPaths.push(folder);
    await store.save();
    explorer.refresh(true);
    return path || indexPath;
  }

  async recordEdit(file) {
    if (!file?.path.startsWith(ROOT + '/')) return;
    const today = localDateKey(new Date());
    if (this.edited.get(file.path) === today) return;
    const { metadataCache, fileManager } = this.plugin.app;
    const meta = metadataCache.getFileCache(file)?.frontmatter;
    if (!meta?.['shakthi-note'] || meta['study-dates']?.includes(today)) return;
    this.edited.set(file.path, today);
    try {
      await fileManager.processFrontMatter(file, data => {
        const dates = data['study-dates'] ||= [];
        if (Array.isArray(dates) && !dates.includes(today)) dates.push(today);
      });
    } catch (error) {
      this.edited.delete(file.path);
      throw error;
    }
  }
}

module.exports = { BookNotes, ROOT, sourceInfo, filename };
