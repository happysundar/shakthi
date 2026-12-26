const { randomUUID } = require('node:crypto');
const { runYtDlp } = require('./youtube-download');
const { withYoutubeCookies } = require('./vivaldi-import');
const { courseraSlug, fetchSyllabus, matchNotes } = require('./coursera');
const { filename, sourceInfo } = require('./book-notes');
const { activeMaterials } = require('./materials');
const { lectureKey } = require('./lecture-progress');

function playlistId(value) {
  try {
    const url = new URL(value);
    const id = url.searchParams.get('list');
    return /^(www\.|m\.)?(youtube\.com|youtu\.be)$/.test(url.hostname) &&
      /^https?:$/.test(url.protocol) && id && /^[\w-]+$/.test(id) ? id : null;
  } catch { return null; }
}

async function fetchPlaylist(id, cookieDeps = {}) {
  const url = 'https://www.youtube.com/playlist?list=' + id;
  const data = await withYoutubeCookies(opts => runYtDlp(['--flat-playlist', '--skip-download', '-J', '--retries', '1',
    '--socket-timeout', '12', url], 60000, 'Could not read the playlist. Check its visibility and network connection.', opts), cookieDeps);
  return JSON.parse(data);
}

function mergeOutline(id, data, previous = []) {
  if (data.id !== id || !Array.isArray(data.entries) || !data.entries.length ||
      (data.playlist_count && data.playlist_count > data.entries.length)) throw Error('Empty or incomplete playlist.');
  const old = new Map(previous.map(item => [item.id, item]));
  const items = [];
  const seen = new Set();
  for (const entry of data.entries) {
    if (!entry?.id || !/^[\w-]+$/.test(entry.id) || !entry.title) throw Error('Missing video metadata.');
    const url = 'https://www.youtube.com/watch?v=' + entry.id + '&list=' + id;
    const key = lectureKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const unavailable = ['private', 'premium_only', 'subscriber_only'].includes(entry.availability)
      || /^\[(private|deleted) video\]$/i.test(entry.title);
    const prior = old.get(key);
    items.push({ ...prior, id: key, title: unavailable && prior ? prior.title : entry.title,
      url, unavailable });
  }
  for (const item of previous) if (!seen.has(item.id)) items.push({ ...item, unavailable: true });
  return items;
}

function safeName(title) {
  let name;
  try { name = filename(title); }
  catch {
    const clean = Array.from(title.replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, ' ').trim().replace(/^\.+/, ''));
    while (Buffer.byteLength(clean.join('')) > 200) clean.pop();
    name = filename(clean.join('') || 'Untitled');
  }
  return name;
}

const escapeText = text => text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]<>!|~$]/g, '\\$&');
function indexBlock(items, folder) {
  let lastModule;
  return ['<!-- shakthi-outline -->', ...items.map(item => {
    const heading = item.module && item.moduleId !== lastModule ? '\n### ' + escapeText(item.module) + '\n\n' : '';
    lastModule = item.moduleId;
    const path = item.note && require('node:path').posix.relative(folder, item.note);
    const note = path ? ' · [Note](<' + path.split('/').map(encodeURIComponent).join('/') + '>)' : '';
    return heading + '- [' + escapeText(item.title) + '](' + item.url + ')' + (item.unavailable ? ' · Unavailable' : '') + note;
  }), '<!-- /shakthi-outline -->'].join('\n');
}

function indexText(site) {
  return '# ' + escapeText(site.title) + '\n\n[Open ' + (site.course.provider === 'coursera' ? 'course' : 'playlist') + '](' + site.url + ')\n\n## Lectures\n\n' +
    indexBlock(site.course.items, site.course.folder) + '\n';
}

async function updateIndex(vault, site, items) {
  const file = vault.getAbstractFileByPath(site.course.folder + '/Index.md');
  if (!file) throw Error('Course index missing. Restore Index.md before refreshing.');
  const old = indexBlock(site.course.items, site.course.folder);
  const next = indexBlock(items, site.course.folder);
  if (old === next) return;
  await vault.process(file, text => {
    if (!text.includes(old)) throw Error('The lecture list was edited. Refresh stopped to protect your changes.');
    return text.replace(old, () => next);
  });
}

function resourceKey(resource) {
  return resource.path || resource.ref || resource.url;
}

function findClassroomSource(room, ref) {
  for (const pdf of activeMaterials(room).pdfPaths) {
    if (sourceInfo(pdf).key === ref) return { pdf };
  }
  for (const site of activeMaterials(room).websites) {
    try {
      if (sourceInfo(site).key === ref) return { site };
    } catch { /* skip unrecognized URLs */ }
  }
  return null;
}

function classroomSourceChoices(room, courseSite) {
  const choices = [];
  for (const pdf of activeMaterials(room).pdfPaths) {
    const info = sourceInfo(pdf);
    choices.push({ ref: info.key, label: info.name + ' · PDF' });
  }
  for (const site of activeMaterials(room).websites) {
    if (site === courseSite || site.course) continue;
    try {
      const info = sourceInfo(site);
      choices.push({ ref: info.key, label: (site.title || info.name) + (info.video ? ' · Video' : ' · Website') });
    } catch { /* skip */ }
  }
  return choices;
}

function resourcesBlock(room, resources, folder) {
  if (!resources?.length) return '';
  const path = require('node:path');
  const lines = resources.map(resource => {
    const tag = resource.kind ? ' · ' + escapeText(resource.kind) : '';
    if (resource.url) return '- [' + escapeText(resource.name) + '](' + resource.url + ')' + tag;
    if (resource.path) {
      const rel = path.posix.relative(folder, resource.path);
      const href = '<' + rel.split('/').map(encodeURIComponent).join('/') + '>';
      return '- [' + escapeText(resource.name) + '](' + href + ')' + tag;
    }
    if (resource.ref) {
      const hit = findClassroomSource(room, resource.ref);
      if (hit?.site?.url) return '- [' + escapeText(resource.name) + '](' + hit.site.url + ')' + tag;
      if (hit?.pdf) {
        const rel = path.posix.relative(folder, hit.pdf);
        const href = '<' + rel.split('/').map(encodeURIComponent).join('/') + '>';
        return '- [' + escapeText(resource.name) + '](' + href + ')' + tag;
      }
    }
    return '- ' + escapeText(resource.name) + tag;
  });
  return ['<!-- shakthi-resources -->', ...lines, '<!-- /shakthi-resources -->'].join('\n');
}

async function syncResourcesIndex(vault, room, site) {
  const file = vault.getAbstractFileByPath(site.course.folder + '/Index.md');
  if (!file) return;
  const block = resourcesBlock(room, site.course.resources, site.course.folder);
  const marker = /<!-- shakthi-resources -->[\s\S]*?<!-- \/shakthi-resources -->/;
  const section = block ? '## Resources\n\n' + block + '\n\n' : '';
  await vault.process(file, text => {
    if (marker.test(text)) {
      if (!block) return text.replace(/\n?## Resources\n\n<!-- shakthi-resources -->[\s\S]*?<!-- \/shakthi-resources -->\n*/m, '\n');
      return text.replace(marker, block);
    }
    if (!block) return text;
    const lectures = '\n## Lectures\n\n';
    if (text.includes(lectures)) return text.replace(lectures, '\n' + section + lectures.trimStart());
    return text.trimEnd() + '\n\n' + section;
  });
}

function openResource(layout, room, resource) {
  if (resource.url) return layout.openWebsiteOrPdfInRightPane({ kind: 'web', url: resource.url, title: resource.name }, room);
  if (resource.path) {
    if (resource.path.endsWith('.pdf')) return layout.openWebsiteOrPdfInRightPane({ kind: 'pdf', file: resource.path }, room);
    return layout.openNoteOrCanvasInLeftPane(resource.path, { room });
  }
  if (resource.ref) {
    const hit = findClassroomSource(room, resource.ref);
    if (!hit) throw Error('Linked material is no longer in this classroom.');
    if (hit.pdf) return layout.openWebsiteOrPdfInRightPane({ kind: 'pdf', file: hit.pdf }, room);
    const site = hit.site;
    return layout.openWebsiteOrPdfInRightPane({ kind: 'web', id: site.id, title: site.title || resource.name,
      url: site.url, startUrl: site.startUrl || site.url, browser: site.browser }, room);
  }
  throw Error('Resource unavailable.');
}

async function importCourse(plugin, room, url, label, browser, fetch) {
  const slug = courseraSlug(url);
  const id = playlistId(url);
  if (!id && !slug) throw Error('Enter a YouTube playlist or Coursera course URL.');
  const link = slug ? 'https://www.coursera.org/learn/' + slug : 'https://www.youtube.com/playlist?list=' + id;
  const data = await (fetch || (slug ? fetchSyllabus : fetchPlaylist))(slug || id);
  const items = slug ? data.items : mergeOutline(id, data);
  const title = label || data.title || id;
  const vault = plugin.app.vault;
  return plugin.layout.enqueue(async () => {
    if (plugin.unloading || plugin.store.getClassroom(room.id) !== room) throw Error('Classroom changed.');
    if (room.websites.some(site => site.course && site.url === link)) throw Error('Course already imported.');
    const base = 'Courses/' + safeName(title);
    let folder = base;
    for (let n = 2; vault.getAbstractFileByPath(folder); n++) folder = base + ' ' + n;
    const site = { id: randomUUID(), url: link, startUrl: link, title, browser,
      course: { provider: slug ? 'coursera' : 'youtube', folder, items, refreshed: Date.now() } };
    if (!vault.getAbstractFileByPath('Courses')) await vault.createFolder('Courses');
    await vault.createFolder(folder);
    const file = await vault.create(folder + '/Index.md', indexText(site));
    room.websites.push(site);
    try { await plugin.store.save(); }
    catch (error) {
      room.websites = room.websites.filter(entry => entry !== site);
      if (await vault.read(file) === indexText(site)) await vault.trash(file, true);
      throw error;
    }
    return site;
  });
}

async function refreshCourse(plugin, room, site, fetch) {
  const id = playlistId(site.url);
  const slug = courseraSlug(site.url);
  if (!id && !slug) throw Error('Invalid course URL.');
  const before = site.course;
  const data = await (fetch || (slug ? fetchSyllabus : fetchPlaylist))(slug || id, before.items);
  await plugin.layout.enqueue(async () => {
    if (plugin.unloading || plugin.store.getClassroom(room.id) !== room || !room.websites.includes(site)) return;
    if (before !== site.course) throw Error('Course changed during refresh. Try again.');
    const omitted = new Set(before.removedIds || []);
    const items = (slug ? data.items : mergeOutline(id, data, site.course.items)).filter(item => !omitted.has(item.id));
    if (before.manualOrder) {
      const rank = new Map(before.items.map((item, i) => [item.id, i]));
      items.sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
    }
    await persistOutline(plugin, site, items, Date.now());
    plugin.explorer.refresh(true);
  });
}

async function splitCourseLectures(plugin, room, sourceSite, lectureIds, targetSiteOrTitle) {
  const { vault } = plugin.app;
  const ids = new Set(lectureIds);
  if (!ids.size) throw Error('Select at least one lecture to move.');
  return plugin.layout.enqueue(async () => {
    if (plugin.unloading || plugin.store.getClassroom(room.id) !== room || !room.websites.includes(sourceSite))
      throw Error('Course no longer available.');
    const beforeSource = sourceSite.course;
    const moving = beforeSource.items.filter(item => ids.has(item.id));
    if (!moving.length) throw Error('Selected lectures are no longer in this course.');
    if (moving.length === beforeSource.items.length)
      throw Error('Cannot move all lectures out of a course. Rename the course instead.');
    const remaining = beforeSource.items.filter(item => !ids.has(item.id));
    const removedIds = [...new Set([...(beforeSource.removedIds || []), ...moving.map(item => item.id)])];

    let targetSite = typeof targetSiteOrTitle === 'object' && targetSiteOrTitle?.course ? targetSiteOrTitle : null;
    let createdFile = null;
    let createdFolder = null;
    const beforeTarget = targetSite?.course;

    if (targetSite) {
      if (!room.websites.includes(targetSite) || targetSite === sourceSite)
        throw Error('Choose another course.');
      const existingIds = new Set(beforeTarget.items.map(item => item.id));
      const nextTargetItems = [
        ...beforeTarget.items,
        ...moving.filter(item => !existingIds.has(item.id)).map(item => structuredClone(item)),
      ];
      const nextTargetRemoved = (beforeTarget.removedIds || []).filter(id => !ids.has(id));
      await updateIndex(vault, targetSite, nextTargetItems);
      targetSite.course = { ...beforeTarget, items: nextTargetItems, removedIds: nextTargetRemoved.length ? nextTargetRemoved : undefined };
    } else {
      const title = (typeof targetSiteOrTitle === 'string' && targetSiteOrTitle.trim()) || (sourceSite.title + ' (Part 2)');
      const base = 'Courses/' + safeName(title);
      let folder = base;
      for (let n = 2; vault.getAbstractFileByPath(folder); n++) folder = base + ' ' + n;
      const firstUrl = moving[0]?.url || sourceSite.url;
      targetSite = {
        id: randomUUID(),
        url: firstUrl,
        startUrl: firstUrl,
        title,
        browser: sourceSite.browser || 'shakthi',
        lectures: {},
        course: {
          provider: beforeSource.provider || 'youtube',
          folder,
          items: moving.map(item => structuredClone(item)),
          refreshed: Date.now(),
          manualOrder: true,
        },
      };
      if (!vault.getAbstractFileByPath('Courses')) await vault.createFolder('Courses');
      await vault.createFolder(folder);
      createdFolder = folder;
      createdFile = await vault.create(folder + '/Index.md', indexText(targetSite));
      const srcIdx = room.websites.indexOf(sourceSite);
      room.websites.splice(srcIdx >= 0 ? srcIdx + 1 : room.websites.length, 0, targetSite);
    }

    for (const item of moving) {
      if (sourceSite.lectures?.[item.id]) {
        (targetSite.lectures ||= {})[item.id] = structuredClone(sourceSite.lectures[item.id]);
      }
    }

    try {
      await updateIndex(vault, sourceSite, remaining);
      sourceSite.course = { ...beforeSource, items: remaining, removedIds };
      room.expandedOutlines = [...new Set([...(room.expandedOutlines || []), targetSite.id])];
      await plugin.store.save();
    } catch (error) {
      sourceSite.course = beforeSource;
      try { await updateIndex(vault, sourceSite, beforeSource.items); } catch {}
      if (beforeTarget) {
        targetSite.course = beforeTarget;
        try { await updateIndex(vault, targetSite, beforeTarget.items); } catch {}
      } else {
        room.websites = room.websites.filter(entry => entry !== targetSite);
        if (createdFile) try { await vault.trash(createdFile, true); } catch {}
        if (createdFolder) try { await removeEmpty(vault, createdFolder); } catch {}
      }
      throw error;
    }
    plugin.explorer.refresh(true);
    return targetSite;
  });
}

async function persistOutline(plugin, site, items, refreshed = site.course.refreshed, manualOrder = site.course.manualOrder) {
  const before = site.course;
  await updateIndex(plugin.app.vault, site, items);
  site.course = { ...before, items, refreshed, manualOrder };
  try { await plugin.store.save(); }
  catch (error) {
    try { await updateIndex(plugin.app.vault, site, before.items); }
    finally { site.course = before; }
    throw error;
  }
}

function editCourse(plugin, room, site, { title, order, original }) {
  return plugin.layout.enqueue(async () => {
    if (plugin.unloading || plugin.store.getClassroom(room.id) !== room || !room.websites.includes(site))
      throw Error('Course no longer available.');
    if (order) {
      const current = site.course.items;
      const byId = new Map(current.map(item => [item.id, item]));
      if (current.length !== original.length || current.some((item, i) => item.id !== original[i]) ||
          order.length !== current.length || new Set(order).size !== current.length || order.some(id => !byId.has(id)))
        throw Error('The lecture list changed. Cancel and reopen Reorder lectures.');
      if (order.some((id, i) => id !== original[i]))
        await persistOutline(plugin, site, order.map(id => byId.get(id)), site.course.refreshed, true);
      return;
    }
    if (!title.trim() || site.title !== original) throw Error('Check the course name and reopen Rename course.');
    const vault = plugin.app.vault;
    const file = vault.getAbstractFileByPath(site.course.folder + '/Index.md');
    const heading = name => '# ' + escapeText(name) + '\n';
    const replaceHeading = (from, to) => vault.process(file, text =>
      text.startsWith(heading(from)) ? heading(to) + text.slice(heading(from).length) : text);
    const generated = file && (await vault.read(file)).startsWith(heading(original));
    if (generated) await replaceHeading(original, title);
    site.title = title;
    try { await plugin.store.save(); }
    catch (error) {
      site.title = original;
      if (generated) await replaceHeading(title, original);
      throw error;
    }
  });
}

function lectureFolder(vault, site, item) {
  if (item.folder) return item.folder;
  const number = item.title.match(/\bLecture\s+(\d+)\b/i)?.[1];
  const prefix = number ? 'Lecture ' + number.padStart(2, '0') + ' - ' : '';
  const base = site.course.folder + '/' + safeName(prefix + item.title.split('|')[0].trim());
  let folder = base;
  for (let n = 2; vault.getAbstractFileByPath(folder) || folder.toLowerCase() === site.course.folder.toLowerCase() + '/course materials'; n++)
    folder = base + ' ' + n;
  return folder;
}

async function ensureFolder(vault, path) {
  if (vault.getAbstractFileByPath(path)) return false;
  await vault.createFolder(path);
  return true;
}

async function removeEmpty(vault, path) {
  const folder = vault.getAbstractFileByPath(path);
  if (folder && !folder.children?.length) await vault.trash(folder, true);
}

function addMaterial(plugin, room, site, item, kind, name, url, source, ref) {
  return plugin.layout.enqueue(async () => {
    const vault = plugin.app.vault;
    const before = site.course;
    if (plugin.getActiveClassroom() !== room || !room.websites.includes(site) ||
        (item && !before.items.includes(item))) throw Error('Reopen the lecture and try again.');
    if (!['Slides', 'Reading', 'Homework', 'Notes'].includes(kind)) throw Error('Choose a material type.');
    const owner = item || before;
    const title = name.trim();
    if (!title) throw Error('Enter a title.');
    if (ref) {
      if (url || source) throw Error('Choose one source type.');
      if (!findClassroomSource(room, ref)) throw Error('Material is no longer in this classroom.');
      if ((owner.resources || []).some(row => row.ref === ref))
        throw Error('That material is already linked to this course.');
      const resources = [...(owner.resources || []), { kind, name: title, ref }];
      site.course = item ? { ...before, items: before.items.map(row => row === item ?
        { ...row, resources } : row) } : { ...before, resources };
      try { await plugin.store.save(); }
      catch (error) {
        site.course = before;
        throw error;
      }
      await syncResourcesIndex(vault, room, site);
      plugin.explorer.refresh(true);
      return ref;
    }
    const folder = item ? lectureFolder(vault, site, item) : before.folder + '/Course materials';
    const dir = folder + '/' + kind;
    const made = await ensureFolder(vault, folder);
    const sub = await ensureFolder(vault, dir);
    const ext = source ? source.extension : 'md';
    const base = dir + '/' + filename(title);
    let path = base + '.' + ext;
    for (let n = 2; vault.getAbstractFileByPath(path); n++) path = base + ' ' + n + '.' + ext;
    const text = '# ' + escapeText(title) + '\n\n' + (url ? '<' + url + '>\n' : '');
    let file;
    try {
      file = source ? await vault.copy(source, path) : await vault.create(path, text);
      const resources = [...(owner.resources || []), { kind, path, name: title, url }];
      site.course = item ? { ...before, items: before.items.map(row => row === item ?
        { ...row, folder, resources } : row) } : { ...before, resources };
      await plugin.store.save();
      await syncResourcesIndex(vault, room, site);
    } catch (error) {
      site.course = before;
      if (file && !source && await vault.read(file) === text) await vault.trash(file, true);
      if (sub) await removeEmpty(vault, dir);
      if (made) await removeEmpty(vault, folder);
      throw error;
    }
    plugin.explorer.refresh(true);
    return path;
  });
}

async function createLectureNote(plugin, room, site, item) {
  const { app: { vault }, layout } = plugin;
  const path = await layout.enqueue(async () => {
    if (plugin.getActiveClassroom() !== room || !room.websites.includes(site) ||
        !site.course.items.includes(item)) throw Error('Reopen the lecture to create a note.');
    if (item.note) {
      if (!vault.getAbstractFileByPath(item.note)) throw Error('Lecture note missing. Restore ' + item.note);
      return item.note;
    }
    const folder = lectureFolder(vault, site, item);
    const made = await ensureFolder(vault, folder);
    let note = folder + '/Notes.md';
    for (let n = 2; vault.getAbstractFileByPath(note); n++) note = folder + '/Notes ' + n + '.md';
    const items = site.course.items.map(row => row === item ? { ...row, folder, note } : row);
    const text = '# ' + escapeText(item.title) + '\n\n[Index](../Index.md) · [Lecture](' + item.url + ')\n\n';
    const file = await vault.create(note, text);
    try { await persistOutline(plugin, site, items); }
    catch (error) {
      if (await vault.read(file) === text) await vault.trash(file, true);
      if (made) await removeEmpty(vault, folder);
      throw error;
    }
    plugin.explorer.refresh(true);
    return note;
  });
  return layout.openNoteOrCanvasInLeftPane(path);
}

async function linkNotes(plugin, room, site, folder) {
  const before = site.course;
  const items = await matchNotes(plugin.app.vault, folder, before.items);
  return plugin.layout.enqueue(async () => {
    if (plugin.store.getClassroom(room.id) !== room || !room.websites.includes(site) || before !== site.course)
      throw Error('Course changed. Try linking the notes again.');
    const count = items.filter((item, i) => item.note && !before.items[i].note).length;
    if (count) {
      await persistOutline(plugin, site, items);
      plugin.explorer.refresh(true);
    }
    return count;
  });
}

function linkLectureNote(plugin, room, site, item, notePath) {
  return plugin.layout.enqueue(async () => {
    const before = site.course;
    if (plugin.store.getClassroom(room.id) !== room || !room.websites.includes(site) || !before.items.includes(item))
      throw Error('Reopen the lecture and try again.');
    if (notePath && !plugin.app.vault.getAbstractFileByPath(notePath))
      throw Error('Selected note no longer exists.');
    const items = before.items.map(row => {
      if (row !== item) return row;
      if (!notePath) {
        const copy = { ...row };
        delete copy.note;
        return copy;
      }
      return { ...row, note: notePath };
    });
    await persistOutline(plugin, site, items);
    plugin.explorer.refresh(true);
    return notePath;
  });
}

module.exports = { addMaterial, classroomSourceChoices, editCourse, findClassroomSource, mergeOutline, indexText,
  importCourse, linkLectureNote, linkNotes, openResource, playlistId, refreshCourse, createLectureNote, resourceKey, resourcesBlock, splitCourseLectures };

function installRefresh(plugin) {
  let busy = false;
  const check = async () => {
    if (busy || plugin.unloading) return;
    busy = true;
    try {
      const { activeMaterials } = require('./materials');
      for (const room of plugin.store.data.classrooms) {
        if (room.archived) continue;
        for (const site of activeMaterials(room).websites) {
          if (plugin.unloading) return;
          if (!site.course || Date.now() - site.course.refreshed < 86400000) continue;
          try { await refreshCourse(plugin, room, site); }
          catch (error) { plugin.logActivity('Course refresh failed for ' + site.title + '. ' + error.message); }
        }
      }
    } finally { busy = false; }
  };
  plugin.app.workspace.onLayoutReady(() => {
    if (plugin.unloading) return;
    const timer = setInterval(check, 3600000);
    plugin.register(() => clearInterval(timer));
    void check();
  });
}
module.exports.installRefresh = installRefresh;
