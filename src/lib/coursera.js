const { lectureKey } = require('./lecture-progress');

function courseraSlug(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || !/^(www\.)?coursera\.org$/.test(url.hostname)) return null;
    return url.pathname.match(/^\/learn\/([\w-]+)(?:\/|$)/)?.[1] || null;
  } catch { return null; }
}

// Read only the serialized public syllabus. Never execute the site's scripts.
function parseSyllabus(html, slug, previous = []) {
  const json = html.match(/window\.__APOLLO_STATE__\s*=\s*(\{[^\n]*?\});\s*(?:window\.|<\/script>)/)?.[1];
  const failure = 'Coursera did not return a complete lecture outline. Existing notes are unchanged.';
  if (!json) throw Error(failure);
  const state = JSON.parse(json);
  const course = Object.values(state).find(row => row?.__typename === 'DescriptionPage_CoursePage' && row.slug === slug);
  if (!course?.material?.weeks?.length || !course.name) throw Error(failure);
  const prior = new Map(previous.map(row => [row.id, row]));
  const items = [];
  const seen = new Set();
  for (const ref of course.material.weeks) {
    const week = state[ref.__ref];
    if (!week?.id || !Array.isArray(week.lectures)) throw Error(failure);
    for (const link of week.lectures) {
      const row = state[link.__ref];
      if (row?.typeName !== 'LECTURE' || !row.name || !row.id || !/^[\w-]+$/.test(row.id) || !row.slug) throw Error(failure);
      const url = 'https://www.coursera.org/learn/' + slug + '/lecture/' + row.id + '/' + encodeURIComponent(row.slug);
      const id = lectureKey(url);
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({ ...prior.get(id), id, url, title: row.name.trim(), moduleId: week.id,
        module: week.name || 'Module ' + week.id, unavailable: false });
    }
  }
  if (!items.length) throw Error(failure);
  const liveModules = new Set(items.map(item => item.moduleId));
  if (previous.some(row => !row.unavailable && !liveModules.has(row.moduleId) && !seen.has(row.id)))
    throw Error('An entire module disappeared. Keeping the previous outline.');
  for (const row of previous) if (!seen.has(row.id))
    items.push({ ...row, unavailable: true, moduleId: 'missing', module: 'Unavailable lectures' });
  return { title: course.name.trim(), items };
}

async function fetchSyllabus(slug, previous) {
  const { requestUrl } = require('obsidian');
  const response = await requestUrl({ url: 'https://www.coursera.org/learn/' + slug });
  return parseSyllabus(response.text, slug, previous);
}

// Match only unambiguous, one-to-one lecture links inside the chosen folder.
async function matchNotes(vault, folder, items) {
  const ids = new Set(items.map(row => row.id));
  const candidates = new Map();
  for (const file of vault.getMarkdownFiles()) {
    if (!file.path.startsWith(folder + '/') || /\/index\.md$/i.test(file.path)) continue;
    const text = await vault.cachedRead(file);
    const links = text.match(/https?:\/\/(?:www\.)?coursera\.org\/learn\/[\w-]+\/lecture\/[\w-]+/gi) || [];
    const matches = new Set(links.map(lectureKey).filter(key => ids.has(key)));
    if (matches.size !== 1) continue;
    const [key] = matches;
    candidates.set(key, candidates.has(key) ? null : file.path);
  }
  return items.map(row => !row.note && candidates.get(row.id) ? { ...row, note: candidates.get(row.id) } : row);
}

module.exports = { courseraSlug, parseSyllabus, fetchSyllabus, matchNotes };
