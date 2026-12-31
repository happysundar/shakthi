// Membership belongs to a classroom. Vault paths are never renamed or deleted.
const fields = ['websites', 'pdfPaths', 'notePaths', 'canvasPaths', 'folderPaths'];

function keyOf(value) {
  if (typeof value === 'string') return 'path:' + value;
  return 'web:' + (value.id || value.startUrl || value.url);
}

function sourceKeyOf(field, item) {
  const { sourceInfo } = require('./book-notes');
  if (field === 'pdfPaths') return sourceInfo(item).key;
  if (field === 'websites') {
    if (item?.course) return 'course:' + item.id;
    try { return sourceInfo(item).key; } catch { return null; }
  }
  return null;
}

function isDone(room, value) {
  return !!room.doneMaterials?.includes(keyOf(value));
}

function excluded(room, value) {
  const key = keyOf(value);
  if (isDone(room, value)) return true;
  if (typeof value !== 'string') {
    return !room.websites?.some(site => keyOf(site) === key) && !!room.removedMaterials?.includes(key);
  }
  if (fields.slice(1).some(field => room[field]?.includes(value))) return false;
  return [room.doneMaterials, room.removedMaterials].some(keys =>
    keys?.some(k => k === key || (k.startsWith('path:') && key.startsWith(k + '/'))));
}

function activeMaterials(room) {
  const result = { ...room };
  for (const field of fields) result[field] = (room[field] || []).filter(value => !isDone(room, value));
  return result;
}

function toggle(room, field, key, enabled) {
  const keys = new Set(room[field]);
  if (enabled) keys.add(key);
  else keys.delete(key);
  room[field] = [...keys];
}

function findBySourceKey(room, key) {
  const { sourceInfo } = require('./book-notes');
  if (key.startsWith('pdf:')) {
    const path = key.slice(4);
    if (room.pdfPaths?.includes(path)) return { field: 'pdfPaths', item: path };
  } else if (key.startsWith('web:')) {
    const hit = (room.websites || []).find(site => {
      try { return sourceInfo(site).key === key; } catch { return false; }
    });
    if (hit) return { field: 'websites', item: hit };
  }
  return null;
}

function hasMaterial(room, field, item) {
  const key = keyOf(item);
  return (room[field] || []).some(other => keyOf(other) === key ||
    (field === 'websites' && (other.url === item.url || (other.startUrl || other.url) === (item.startUrl || item.url))));
}

function editMaterial(room, field, value, operation, destination) {
  const key = keyOf(value);
  const index = room[field].findIndex(item => keyOf(item) === key);
  if (index < 0) throw new Error('Material no longer in this classroom.');
  const item = room[field][index];
  const done = isDone(room, item);
  const transfer = operation === 'move' || operation === 'copy';
  if (transfer && (!destination || destination === room)) throw new Error('Choose another classroom.');
  if (transfer && hasMaterial(destination, field, item)) {
    throw new Error('Already in ' + destination.name + '. No changes made.');
  }
  const changes = [];
  const record = (apply, undo) => {
    apply();
    changes.unshift(undo);
  };
  const setProp = (obj, prop, next) => {
    const had = Object.hasOwn(obj, prop);
    const prev = obj[prop];
    record(() => {
      if (next === undefined) delete obj[prop];
      else obj[prop] = next;
    }, () => {
      if (had) obj[prop] = prev;
      else delete obj[prop];
    });
  };
  const mark = (target, name, itemKey, enabled) => {
    const was = !!target[name]?.includes(itemKey);
    record(() => toggle(target, name, itemKey, enabled), () => toggle(target, name, itemKey, was));
  };
  const transferItem = (srcField, srcItem, removeSource) => {
    const itemKey = keyOf(srcItem);
    const itemDone = isDone(room, srcItem);
    if (!hasMaterial(destination, srcField, srcItem)) {
      const copy = structuredClone(srcItem);
      const target = destination[srcField] ||= [];
      record(() => target.push(copy), () => target.splice(target.indexOf(copy), 1));
      mark(destination, 'doneMaterials', itemKey, itemDone);
      mark(destination, 'removedMaterials', itemKey, false);
    }
    if (srcField === 'pdfPaths' && room.pdfStates?.[srcItem]) {
      const states = destination.pdfStates ? structuredClone(destination.pdfStates) : {};
      states[srcItem] = structuredClone(room.pdfStates[srcItem]);
      setProp(destination, 'pdfStates', states);
    }
    if (removeSource) {
      const source = room[srcField];
      const idx = source.findIndex(entry => keyOf(entry) === itemKey);
      if (idx >= 0) {
        const removed = source[idx];
        record(() => source.splice(idx, 1), () => source.splice(idx, 0, removed));
        mark(room, 'removedMaterials', itemKey, true);
        mark(room, 'doneMaterials', itemKey, false);
      }
    }
  };
  if (transfer) {
    transferItem(field, item, operation === 'move');
    const srcKey = sourceKeyOf(field, item);
    if (srcKey) {
      const remove = operation === 'move';
      const folder = room.chapterDirs?.[srcKey];
      if (folder) {
        setProp(destination, 'chapterDirs', { ...destination.chapterDirs, [srcKey]: folder });
        if (room.folderPaths?.includes(folder)) {
          const shared = Object.entries(room.chapterDirs || {}).some(([k, v]) => k !== srcKey && v === folder);
          transferItem('folderPaths', folder, remove && !shared);
        }
        if (remove) {
          const nextDirs = { ...room.chapterDirs };
          delete nextDirs[srcKey];
          setProp(room, 'chapterDirs', Object.keys(nextDirs).length ? nextDirs : undefined);
        }
      }
      if (room.webOutlines?.[srcKey]) {
        setProp(destination, 'webOutlines', {
          ...destination.webOutlines,
          [srcKey]: structuredClone(room.webOutlines[srcKey]),
        });
        if (remove) {
          const nextOutlines = { ...room.webOutlines };
          delete nextOutlines[srcKey];
          setProp(room, 'webOutlines', Object.keys(nextOutlines).length ? nextOutlines : undefined);
        }
      }
      if (room.hiddenOutlineEntries?.[srcKey]) {
        setProp(destination, 'hiddenOutlineEntries', {
          ...destination.hiddenOutlineEntries,
          [srcKey]: structuredClone(room.hiddenOutlineEntries[srcKey]),
        });
        if (remove) {
          const nextHidden = { ...room.hiddenOutlineEntries };
          delete nextHidden[srcKey];
          setProp(room, 'hiddenOutlineEntries', Object.keys(nextHidden).length ? nextHidden : undefined);
        }
      }
      if (room.chapterNotes?.[srcKey]) {
        setProp(destination, 'chapterNotes', {
          ...destination.chapterNotes,
          [srcKey]: structuredClone(room.chapterNotes[srcKey]),
        });
        if (remove) {
          const nextChapterNotes = { ...room.chapterNotes };
          delete nextChapterNotes[srcKey];
          setProp(room, 'chapterNotes', Object.keys(nextChapterNotes).length ? nextChapterNotes : undefined);
        }
      }
      if (room.bookLayouts?.[srcKey]) {
        setProp(destination, 'bookLayouts', {
          ...destination.bookLayouts,
          [srcKey]: structuredClone(room.bookLayouts[srcKey]),
        });
        if (remove) {
          const nextBookLayouts = { ...room.bookLayouts };
          delete nextBookLayouts[srcKey];
          setProp(room, 'bookLayouts', Object.keys(nextBookLayouts).length ? nextBookLayouts : undefined);
        }
      }
      if (remove && room.activeBookKey === srcKey) {
        setProp(room, 'activeBookKey', null);
      }
      for (const [suppKey, parentKey] of Object.entries(room.supplements || {})) {
        if (parentKey !== srcKey) continue;
        const found = findBySourceKey(room, suppKey);
        if (found) transferItem(found.field, found.item, remove);
        setProp(destination, 'supplements', { ...destination.supplements, [suppKey]: srcKey });
        if (remove) {
          const nextSupps = { ...room.supplements };
          delete nextSupps[suppKey];
          setProp(room, 'supplements', Object.keys(nextSupps).length ? nextSupps : undefined);
        }
      }
      if (field === 'pdfPaths' && room.pdfChapters?.[item]?.length) {
        const parts = structuredClone(room.pdfChapters[item]);
        for (const part of parts) {
          if (part.pdf && room.pdfPaths?.includes(part.pdf)) transferItem('pdfPaths', part.pdf, remove);
          if (part.note && room.notePaths?.includes(part.note)) transferItem('notePaths', part.note, remove);
        }
        setProp(destination, 'pdfChapters', { ...destination.pdfChapters, [item]: parts });
        if (remove) {
          const nextChapters = { ...room.pdfChapters };
          delete nextChapters[item];
          setProp(room, 'pdfChapters', Object.keys(nextChapters).length ? nextChapters : undefined);
        }
      }
      const bookLinks = (room.topicLinks || []).filter(link => link.book === srcKey);
      if (bookLinks.length) {
        const existing = destination.topicLinks || [];
        const merged = [...existing];
        for (const link of bookLinks) {
          if (!merged.some(l => l.topic === link.topic && l.book === link.book && l.chapter === link.chapter)) {
            merged.push(structuredClone(link));
          }
          if (room.notePaths?.includes(link.topic) && !destination.notePaths?.includes(link.topic)) {
            transferItem('notePaths', link.topic, false);
          }
        }
        setProp(destination, 'topicLinks', merged);
        if (remove) {
          const remaining = (room.topicLinks || []).filter(link => link.book !== srcKey);
          setProp(room, 'topicLinks', remaining.length ? remaining : undefined);
        }
      }
    }
    if (field === 'notePaths') {
      const noteLinks = (room.topicLinks || []).filter(link => link.topic === item);
      if (noteLinks.length) {
        const existing = destination.topicLinks || [];
        const merged = [...existing];
        for (const link of noteLinks) {
          if (!merged.some(l => l.topic === link.topic && l.book === link.book && l.chapter === link.chapter)) {
            merged.push(structuredClone(link));
          }
        }
        setProp(destination, 'topicLinks', merged);
        if (operation === 'move') {
          const remaining = (room.topicLinks || []).filter(link => link.topic !== item);
          setProp(room, 'topicLinks', remaining.length ? remaining : undefined);
        }
      }
    }
  } else if (operation === 'unpin') {
    if (field !== 'notePaths' || done || !/\.md$/i.test(item)) throw new Error('Choose a pinned topic note.');
    setProp(room, field, room[field].filter(path => path !== item));
    if (room.removedMaterials?.includes(key)) mark(room, 'removedMaterials', key, false);
  } else if (operation === 'remove') {
    const srcKey = sourceKeyOf(field, item);
    if (srcKey && room.activeBookKey === srcKey) setProp(room, 'activeBookKey', null);
    const source = room[field];
    record(() => source.splice(index, 1), () => source.splice(index, 0, item));
    mark(room, 'removedMaterials', key, true);
    mark(room, 'doneMaterials', key, false);
  } else if (operation === 'done' || operation === 'restore') {
    const srcKey = sourceKeyOf(field, item);
    if (operation === 'done' && srcKey && room.activeBookKey === srcKey) setProp(room, 'activeBookKey', null);
    mark(room, 'doneMaterials', key, operation === 'done');
  }
  // Refuse stale undo after Sync or settings changes. Never roll back study time.
  const rooms = transfer ? [room, destination] : [room];
  const snapshotRoom = r => [
    ...fields.map(f => [r[f], (r[f] || []).slice()]),
    r.doneMaterials, r.removedMaterials,
  ];
  const versions = rooms.map(snapshotRoom);
  return {
    rooms,
    undo() {
      if (rooms.some((r, i) => {
        const snap = versions[i];
        if (r.doneMaterials !== snap[fields.length] || r.removedMaterials !== snap[fields.length + 1]) return true;
        return fields.some((f, fi) => {
          const [list, items] = snap[fi];
          return r[f] !== list || (list && (list.length !== items.length || list.some((v, j) => v !== items[j])));
        });
      })) throw new Error('Classroom changed. Undo is no longer available.');
      for (const revert of changes) revert();
    },
  };
}

module.exports = { hasMaterial, fields, keyOf, isDone, excluded, activeMaterials, editMaterial };

