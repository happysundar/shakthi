const { excluded } = require('./materials');

function localDateKey(date) {
  const pad = value => String(value).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

function dayAt(key, delta = 0) {
  const date = new Date(key + 'T12:00:00');
  date.setDate(date.getDate() + delta);
  return date;
}

function fileMaterial(room, path) {
  if (!path || excluded(room, path)) return null;
  const belongs = room.folderPaths?.some(dir => path.startsWith(dir + '/')) ||
    ['notePaths', 'canvasPaths', 'pdfPaths'].some(field => room[field]?.includes(path));
  if (!belongs) return null;
  const kind = /\.md$/i.test(path) ? 'note' : /\.pdf$/i.test(path) ? 'pdf' :
    /\.canvas$/i.test(path) ? 'canvas' : 'file';
  return { kind, path, title: path.split('/').pop().replace(/\.(md|canvas|pdf)$/i, '') };
}

function webMaterial(room, view) {
  if (!view?.ready || view.closed || !view.wv) return null;
  const { isAuthUrl, isSameBookOrCourse } = require('./webview');
  const url = view.currentUrl();
  if (!url || isAuthUrl(url)) return null;
  const site = room.websites?.find(item => isSameBookOrCourse(item.startUrl || item.url, url));
  if (!site || excluded(room, site)) return null;
  const parsed = new URL(url);
  const chapter = parsed.pathname.match(/\/(?:chapter[-_]?|ch)(\d+)/i)?.[1];
  const title = [view.wv.getTitle?.(), site.title].find(t => t && !/https?:\/\//i.test(t)) || parsed.hostname;
  // Keep just the classroom material identifier and readable title. Never copy the URL into history.
  const prefix = chapter && !new RegExp('^(?:chapter )?0*' + chapter + '\\b', 'i').test(title)
    ? 'Chapter ' + Number(chapter) + ' · ' : '';
  return { kind: 'web', siteId: site.id, title: prefix + title.replace(/\s+/g, ' ').trim().slice(0, 110) };
}

function recordMaterial(entry, item, now, edited = false) {
  if (!item) return;
  const key = item.path ? 'file:' + item.path : 'web:' + (item.siteId || '') + ':' + item.title;
  const materials = entry.materials ||= {};
  const record = materials[key] ||= { ...item, first: now };
  record.last = now;
  if (edited) record.edited = now;
  return record;
}

function touchItems(entry) {
  return Object.values(entry?.materials || {}).sort((a, b) => b.last - a.last);
}

function monthSummary(tracker, roomId, month, today) {
  const first = dayAt(month + '-01');
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const days = [];
  let total = 0, count = 0;
  const weeks = [];
  const offset = (first.getDay() + 6) % 7;
  for (let i = 0; i < last; i++) {
    const key = localDateKey(dayAt(month + '-01', i));
    const seconds = tracker.getSeconds(key, roomId);
    const week = Math.floor((offset + i) / 7);
    weeks[week] = (weeks[week] || 0) + seconds;
    const entry = tracker.plugin.store.data.studyStats?.[key]?.[roomId];
    const items = touchItems(entry);
    days.push({ key, seconds, items, entry });
    total += seconds;
    if (seconds) count++;
  }
  let streak = 0;
  let cursor = days.at(-1).key < today ? days.at(-1).key : today;
  if (cursor === today && !tracker.getSeconds(today, roomId)) cursor = localDateKey(dayAt(today, -1));
  while (tracker.getSeconds(cursor, roomId)) {
    streak++;
    cursor = localDateKey(dayAt(cursor, -1));
  }
  return { days, offset, total, count, weeks, streak };
}

module.exports = { localDateKey, dayAt, fileMaterial, webMaterial, recordMaterial, touchItems, monthSummary };
