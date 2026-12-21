// Membership belongs to a classroom. Vault paths are never renamed or deleted.
const fields = ['websites', 'pdfPaths', 'notePaths', 'canvasPaths', 'folderPaths'];

function keyOf(value) {
  if (typeof value === 'string') return 'path:' + value;
  return 'web:' + (value.id || value.startUrl || value.url);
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

function editMaterial(room, field, value, operation, destination) {
  const key = keyOf(value);
  const index = room[field].findIndex(item => keyOf(item) === key);
  if (index < 0) throw new Error('Material no longer in this classroom.');
  const item = room[field][index];
  const done = isDone(room, item);
  const transfer = operation === 'move' || operation === 'copy';
  if (transfer && (!destination || destination === room)) throw new Error('Choose another classroom.');
  if (transfer && destination[field].some(other => keyOf(other) === key ||
      (field === 'websites' && (other.url === item.url || (other.startUrl || other.url) === (item.startUrl || item.url))))) {
    throw new Error('Already in ' + destination.name + '. No changes made.');
  }
  const changes = [];
  const record = (apply, undo) => {
    apply();
    changes.unshift(undo);
  };
  const mark = (target, name, enabled) => {
    const was = !!target[name]?.includes(key);
    record(() => toggle(target, name, key, enabled), () => toggle(target, name, key, was));
  };
  if (transfer) {
    const copy = structuredClone(item);
    const target = destination[field];
    record(() => target.push(copy), () => target.splice(target.indexOf(copy), 1));
    mark(destination, 'doneMaterials', done);
    mark(destination, 'removedMaterials', false);
    if (field === 'pdfPaths' && room.pdfStates?.[item]) {
      const states = destination.pdfStates ||= {};
      const previous = states[item];
      record(() => { states[item] = structuredClone(room.pdfStates[item]); }, () => {
        if (previous) states[item] = previous;
        else delete states[item];
      });
    }
  }
  if (operation === 'move' || operation === 'remove') {
    const source = room[field];
    record(() => source.splice(index, 1), () => source.splice(index, 0, item));
    mark(room, 'removedMaterials', true);
    mark(room, 'doneMaterials', false);
  } else if (operation === 'done' || operation === 'restore') {
    mark(room, 'doneMaterials', operation === 'done');
  }
  // Refuse stale undo after Sync or settings changes. Never roll back study time.
  const rooms = transfer ? [room, destination] : [room];
  const versions = rooms.map(r => [r[field], r[field].slice(), r.doneMaterials, r.removedMaterials]);
  return {
    rooms,
    undo() {
      if (rooms.some((r, i) => {
        const [list, items, finished, removed] = versions[i];
        return r[field] !== list || r.doneMaterials !== finished || r.removedMaterials !== removed ||
          list.length !== items.length || list.some((v, j) => v !== items[j]);
      })) throw new Error('Classroom changed. Undo is no longer available.');
      for (const revert of changes) revert();
    },
  };
}

module.exports = { fields, keyOf, isDone, excluded, activeMaterials, editMaterial };

