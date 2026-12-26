// Runs inside the publisher's existing reader. Return navigation metadata only.
function readContents(action) {
  const manning = location.hostname === 'livebook.manning.com';
  if (!manning && location.hostname !== 'learning.oreilly.com') return null;
  const button = document.querySelector(manning ? '#toc-icon-container' : '[data-testid="table-of-contents-button"]');
  const root = document.querySelector(manning ? '.toc-book-elements-container' :
    'aside[aria-label="Table of contents"] [class*="tocScrollWrapper"], [data-testid="toc"]');
  if (action === 'close') {
    if (manning) document.querySelector('#toc-notebook-menu.text-slide-menu-shown .close-button')?.click();
    if (!manning) document.querySelector('aside[aria-label="Table of contents"] button[aria-label="Close table of contents"]')?.click();
    return null;
  }
  if (!root) {
    if (action === 'open' && button && !button.classList.contains('selected') &&
        button.getAttribute('aria-expanded') !== 'true') {
      button.click();
      return { opened: true };
    }
    return null;
  }
  const links = root.querySelectorAll(manning ? 'a.book-element-link[href]' : 'a[href]');
  return Array.from(links).filter(el => el.getAttribute('href')?.trim() &&
    !(manning && /^(Chapters|Front matter|Back matter)$/i.test(el.textContent.trim()))).map(el => {
    const number = el.querySelector('.toc-numbering,.toc-subsection-numbering')?.textContent.trim();
    let title = el.textContent.trim().replace(/\s+/g, ' ');
    if (number && title.startsWith(number)) title = number + ' ' + title.slice(number.length).trim();
    const url = new URL(el.href, location.href);
    return { title, url: url.origin + url.pathname + url.hash, section: el.getAttribute('data-short-name') || '' };
  });
}

function publisher(url) {
  if (/^https:\/\/livebook\.manning\.com\/book\/[\w-]+\/?$/.test(url)) return 'Manning';
  if (/^https:\/\/learning\.oreilly\.com\/library\/view\/[\w-]+\/[\w-]+\/$/.test(url)) return 'O’Reilly';
  return null;
}

function target(base, value) {
  try {
    const url = new URL(value);
    const prefix = base.replace(/\/$/, '') + '/';
    const path = url.origin + url.pathname;
    if (!path.startsWith(prefix) || url.username || url.password || !publisher(base)) return null;
    const suffix = path.slice(prefix.length);
    if (!/^[\w.-]+(?:\/[\w.-]+)*\/?$/.test(suffix)) return null;
    const anchor = /^#[\w.-]+$/.test(url.hash) ? url.hash : '';
    return path.replace(/\/$/, '') + anchor;
  } catch { return null; }
}

function buildTree(base, links) {
  const roots = [];
  const seen = new Set();
  const sections = new Map();
  let chapter, part;
  for (const link of links) {
    const url = target(base, link.url);
    if (!url || !link.title?.trim() || seen.has(url)) continue;
    seen.add(url);
    const node = { title: link.title.trim(), url, children: [] };
    let parent;
    if (publisher(base) === 'Manning') {
      const section = link.section || '';
      if (/\/\d+$/.test(url)) {
        parent = sections.get(section.split('.').slice(0, -1).join('.')) || chapter;
        if (section) sections.set(section, node);
      } else {
        sections.clear();
        chapter = node;
      }
    } else {
      if (/\/part\d+\.html$/i.test(url)) part = node;
      else if (/\/ch\d+\.html$/i.test(url)) parent = part;
      else part = null;
    }
    (parent ? parent.children : roots).push(node);
  }
  return roots;
}


function findReader(plugin, book) {
  const manager = plugin.webviewManager;
  const readers = [...manager.views, ...manager.native.values()];
  return readers.find(reader => {
    if (reader.closed || !reader.ready || !reader.wv || reader.websiteEntry?.() !== book.value) return false;
    const url = reader.currentUrl();
    return url.split(/[?#]/)[0].replace(/\/$/, '') === book.url.replace(/\/$/, '') || target(book.url, url);
  });
}

async function collect(reader, base) {
  const guest = reader.wv;
  const page = reader.currentUrl();
  const same = () => !reader.closed && reader.wv === guest && reader.currentUrl() === page;
  const run = mode => guest.executeJavaScript('(' + readContents + ')(' + JSON.stringify(mode) + ')');
  let opened = false;
  try {
    for (let i = 0; i < 30 && same(); i++) {
      const result = await run(i ? 'read' : 'open');
      if (result?.opened) opened = true;
      if (Array.isArray(result) && result.length && same()) {
        const roots = buildTree(base, result);
        if (roots.length) return roots;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw Error('Open the publisher’s table of contents and retry.');
  } finally {
    if (opened && same()) {
      // Manning mounts the list before its slide-in animation finishes.
      await new Promise(resolve => setTimeout(resolve, 400));
      if (same()) await run('close').catch(() => {});
    }
  }
}

const pending = new WeakMap();
async function refreshWebBook(explorer, room, book, openBook) {
  const plugin = explorer.plugin;
  if (pending.has(book.value)) return pending.get(book.value);
  const work = (async () => {
    let reader = findReader(plugin, book);
    if (!reader) {
      await openBook();
      for (let n = 0; n < 40 && !reader; n++) {
        if (plugin.unloading || room !== plugin.getActiveClassroom()) return;
        await new Promise(resolve => setTimeout(resolve, 250));
        reader = findReader(plugin, book);
      }
    }
    if (!reader) throw Error('Open the book and sign in, then choose Refresh outline.');
    const roots = await collect(reader, book.url);
    if (plugin.unloading || room !== plugin.getActiveClassroom() || !room.websites.includes(book.value) ||
        require('./book-notes').sourceInfo(book.value).key !== book.key) return;
    const previous = room.webOutlines;
    if (previous?.[book.key]?.length > roots.length)
      throw Error('Fewer top-level entries than before. Kept the saved outline.');
    room.webOutlines = { ...previous, [book.key]: roots };
    try { await plugin.store.save(); }
    catch (error) { room.webOutlines = previous; throw error; }
    explorer.refresh(true);
  })();
  pending.set(book.value, work);
  try { return await work; } finally { pending.delete(book.value); }
}

function webNotes(book, roots, metadataCache, chapterNotes = {}, vault = null) {
  const urls = new Map();
  const matches = new Map();
  const numbered = new Map();
  const explicit = new Map();
  function visit(nodes) {
    for (const node of nodes) {
      urls.set(node.url, node);
      if (vault && chapterNotes?.[node.url]) {
        const file = vault.getAbstractFileByPath(chapterNotes[node.url]);
        if (file) explicit.set(node, file);
      }
      const number = node.url.match(/\/(?:chapter-|ch)0*(\d+)(?:\.html)?$/i)?.[1];
      if (number) numbered.set(number, numbered.has(number) ? null : node);
      visit(node.children);
    }
  }
  visit(roots);
  for (const file of book.files) {
    const links = metadataCache?.getFileCache(file)?.links || [];
    const found = new Set(links.map(link => urls.get(target(book.url, link.link))).filter(Boolean));
    const number = file.basename?.match(/^chapter\s+0*(\d+)\b/i)?.[1];
    if (!found.size && numbered.get(number)) found.add(numbered.get(number));
    if (found.size !== 1) continue;
    const [node] = found;
    matches.set(node, matches.has(node) ? null : file);
  }
  for (const [node, file] of explicit) matches.set(node, file);
  return matches;
}

module.exports = { readContents, publisher, buildTree, target, collect, refreshWebBook, webNotes };
