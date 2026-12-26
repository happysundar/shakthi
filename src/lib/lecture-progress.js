// Completion belongs to the lecture, independent of its resume URL and playlist position.
function lectureKey(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const parts = url.pathname.split('/').filter(Boolean);
  if (/(^|\.)coursera\.org$/.test(url.hostname) && parts[0] === 'learn' &&
      parts[2] === 'lecture' && parts[3]) return 'coursera:' + parts[1] + ':' + parts[3];
  const id = url.hostname === 'youtu.be' ? parts[0] :
    /(^|\.)youtube\.com$/.test(url.hostname) && parts[0] === 'watch' && url.searchParams.get('v');
  return id ? 'youtube:' + id : null;
}

function completed(record) {
  return record?.override ?? Boolean(record?.automatic);
}

function recordPlayed(site, url, { videoDuration: duration, playedRanges }) {
  if (!Number.isFinite(duration) || duration <= 0 || !playedRanges?.length) return false;
  const key = lectureKey(url);
  if (!key) return false;
  const previous = site.lectures?.[key];
  if (previous?.automatic) return false;
  const ranges = [];
  for (const pair of [...(previous?.ranges || []), ...playedRanges]
    .filter(pair => Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1]))
    .sort((a, b) => a[0] - b[0])) {
    const start = Math.max(0, pair[0]);
    const end = Math.min(duration, pair[1]);
    if (end <= start) continue;
    const last = ranges.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  if (!ranges.length) return false;
  const watched = ranges.reduce((sum, [a, b]) => sum + b - a, 0);
  const automatic = watched >= duration * 0.95;
  if (!automatic && previous?.duration === duration && JSON.stringify(previous.ranges) === JSON.stringify(ranges)) return false;
  (site.lectures ||= {})[key] = { ...previous, duration, ranges, automatic };
  return true;
}

function registerLectureCommands(plugin) {
  for (const [id, name, override] of [
    ['complete', 'Mark lecture complete', true],
    ['incomplete', 'Mark lecture incomplete', false],
    ['automatic', 'Resume automatic lecture completion', null],
  ]) {
    plugin.addCommand({ id: 'lecture-' + id, name, checkCallback(checking) {
      const { workspace } = plugin.app;
      const view = (workspace.getMostRecentLeaf?.() ?? workspace.activeLeaf)?.view;
      const reader = view?.getViewType?.() === 'webviewer' ? plugin.webviewManager.native.get(view) : view;
      const url = reader?.currentUrl?.();
      const key = lectureKey(url);
      if (!key) return false;
      const site = reader.websiteEntry?.();
      if (!site || site === reader.state || !require('./webview').isSameBookOrCourse(site.startUrl || site.url, url)) return false;
      const previous = site.lectures?.[key];
      if (override === null ? previous?.override == null : completed(previous) === override) return false;
      if (!checking) plugin.run(async () => {
        const record = { ...previous, override };
        (site.lectures ||= {})[key] = record;
        try { await plugin.store.save(); }
        catch (error) {
          if (previous?.override == null) delete site.lectures[key].override;
          else site.lectures[key].override = previous.override;
          throw error;
        }
        plugin.explorer?.refresh();
        const { Notice } = require('obsidian');
        new Notice((override === null ? 'Automatic tracking resumed. ' : '') +
          (completed(record) ? 'Lecture complete' : 'Lecture incomplete'));
      });
      return true;
    } });
  }
}

module.exports = { lectureKey, completed, recordPlayed, registerLectureCommands };
