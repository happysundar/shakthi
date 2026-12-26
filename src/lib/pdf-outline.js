// PDF.js destinations use zero-based indices. Obsidian and Lumen use one-based pages.
async function extractBookmarks(doc) {
  const pages = new Map();
  async function resolve(dest) {
    try {
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (!Array.isArray(dest)) return null;
      const ref = dest[0];
      let index = ref;
      if (Number.isInteger(ref?.num)) {
        const key = ref.num + ':' + ref.gen;
        if (!pages.has(key)) pages.set(key, doc.getPageIndex(ref));
        index = await pages.get(key);
      }
      return Number.isInteger(index) && index >= 0 && index < doc.numPages ? index + 1 : null;
    } catch { return null; }
  }
  async function walk(nodes) {
    const result = [];
    for (const node of nodes || []) {
      const page = await resolve(node.dest);
      const children = await walk(node.items);
      if (!page && !children.length) continue;
      const title = node.title?.trim() || (page ? 'Page ' + page : 'Section');
      result.push({ title, page, children });
    }
    return result;
  }
  return walk(await doc.getOutline());
}

const cache = new WeakMap();
function fileStamp(file) {
  return file.stat?.mtime + ':' + file.stat?.size;
}

function cachedBookmarks(vault, path) {
  const file = vault.getAbstractFileByPath(path);
  const entry = cache.get(file);
  return entry && entry.stamp === fileStamp(file) ? entry.roots : undefined;
}

function bookmarksFor(vault, path, load = () => require('obsidian').loadPdfJs()) {
  const file = vault.getAbstractFileByPath(path);
  if (!file) return Promise.reject(Error('PDF unavailable.'));
  const stamp = fileStamp(file);
  const existing = cache.get(file);
  if (existing?.stamp === stamp) return existing.work;
  const work = (async () => {
    const pdf = await load();
    const data = new Uint8Array(await vault.readBinary(file));
    const task = pdf.getDocument({ data, isEvalSupported: false });
    try { return await extractBookmarks(await task.promise); }
    finally { await task.destroy(); }
  })();
  const entry = { stamp, work };
  cache.set(file, entry);
  work.then(roots => { entry.roots = roots; }, () => {
    if (cache.get(file) === entry) cache.delete(file);
  });
  return work;
}

// Use only explicit page links. A shared page or multiple notes is ambiguous.
function attachNotes(book, roots, metadataCache, chapterNotes = {}, vault = null) {
  const destinations = new Map();
  const matches = new Map();
  const explicit = new Map();
  function collect(nodes) {
    for (const node of nodes) {
      if (node.page) {
        destinations.set(node.page, destinations.has(node.page) ? null : node);
        const explicitPath = chapterNotes?.['page:' + node.page] || chapterNotes?.[node.title];
        if (vault && explicitPath) {
          const file = vault.getAbstractFileByPath(explicitPath);
          if (file) explicit.set(node, file);
        }
      }
      collect(node.children);
    }
  }
  collect(roots);
  for (const file of book.files) {
    const pageLinks = new Set();
    for (const link of metadataCache?.getFileCache(file)?.links || []) {
      const match = /^(.+)#page=(\d+)(?:&.*)?$/.exec(link.link);
      if (!match) continue;
      if (metadataCache.getFirstLinkpathDest(match[1], file.path)?.path === book.pdf)
        pageLinks.add(Number(match[2]));
    }
    if (pageLinks.size !== 1) continue;
    const node = destinations.get([...pageLinks][0]);
    if (node) matches.set(node, matches.has(node) ? null : file);
  }
  for (const [node, file] of explicit) matches.set(node, file);
  return matches;
}

function renderBookmarks(body, context, renderEntry) {
  const { explorer, material: book } = context;
  const { app } = explorer.plugin;
  const host = body.createDiv({ cls: 'sh-pdf-outline' });
  const message = host.createEl('small', { text: 'Reading PDF bookmarks…' });
  const notes = body.createDiv();
  function renderNotes(files) {
    notes.replaceChildren();
    if (files.length) notes.createEl('strong', { text: 'Chapter notes' });
    for (const file of files) renderEntry(notes, { id: file.path, note: file.path, title: file.basename, file });
  }
  renderNotes(book.files);
  const file = app.vault.getAbstractFileByPath(book.pdf);
  const pending = bookmarksFor(app.vault, book.pdf);
  const cached = cache.get(file)?.roots;
  // Synchronous cache hits let the Explorer restore keyboard focus and scroll after a redraw.
  if (cached) display(cached);
  else pending.then(roots => {
    if (host.isConnected && !explorer.plugin.unloading) display(roots);
  }).catch(error => {
    message.textContent = 'Could not read PDF bookmarks. Reopen the outline to retry.';
    console.warn('[Shakthi] PDF outline', error);
  });
  function display(roots) {
    if (!roots.length) {
      host.remove();
      context.onEmptyBookmarks?.();
      return;
    }
    context.showChapterPages?.(roots);
    const matches = attachNotes(book, roots, app.metadataCache, context.room?.chapterNotes?.[book.key], app.vault);
    const linked = new Set(matches.values());
    if (linked.size) renderNotes(book.files.filter(file => !linked.has(file)));
    host.replaceChildren();
    require('./outline-tree').renderTree(host, roots, matches, context, renderEntry);
  }
}

module.exports = { extractBookmarks, cachedBookmarks, bookmarksFor, attachNotes, renderBookmarks };
