const { normalizeBookmark } = require('./browser');
const { classroomStyle } = require('./classroom-style');
const classroomDefaults = {
  name: 'Untitled',
  cover: null,
  archived: false,
  paperPreset: 'none', paperOverlayOnReader: true,
  folderPaths: [], notePaths: [], canvasPaths: [], pdfPaths: [], pdfStates: {},
  doneMaterials: [], removedMaterials: [],
  websites: [], dailyGoal: { text: '', targetMinutes: 0, completedDate: null },
  activeBookKey: null,
  savedLayout: null,
};

function normalizeClassroom(classroom) {
  const result = { ...structuredClone(classroomDefaults), ...structuredClone(classroom) };
  Object.assign(result, classroomStyle(result));
  for (const key of ['folderPaths', 'notePaths', 'canvasPaths', 'pdfPaths', 'websites', 'doneMaterials', 'removedMaterials']) {
    if (!Array.isArray(result[key])) result[key] = [];
  }
  result.dailyGoal = { ...classroomDefaults.dailyGoal, ...result.dailyGoal };
  result.archived = Boolean(result.archived);
  result.activeBookKey = typeof result.activeBookKey === 'string' ? result.activeBookKey : null;
  result.pdfStates ||= {};
  for (const site of result.websites) normalizeBookmark(site);
  return result;
}

const DEFAULT_DATA = {
  browserPreferences: {},
  classrooms: [],
  activeClassroomId: null,
  lastClassroomId: null,
  defaultPaperPreset: 'none',
  siteLogins: [
    ['manning', 'Manning', 'manning.com', ''],
    ['oreilly', "O'Reilly", 'oreilly.com', 'https://www.oreilly.com/member/login/'],
    ['coursera', 'Coursera', 'coursera.org', 'https://www.coursera.org/?authMode=login'],
  ].map(([id, name, domain, loginUrl]) => ({
    id, name, domain, loginUrl, use1Password: true, opItem: domain,
    username: '', passwordSecret: '', syncedPassword: '', enabled: true,
    taughtSelectors: { signInTrigger: '', usernameInput: '', nextButton: '', passwordInput: '', submitButton: '' },
  })),
  studyStats: {},
};

function migrateFocusModes(legacy) {
  const data = structuredClone(DEFAULT_DATA);
  if (!Array.isArray(legacy?.presets)) return data;
  for (const preset of legacy.presets) {
    if (typeof preset?.id !== 'string' || typeof preset.name !== 'string') continue;
    const index = data.classrooms.findIndex(classroom => classroom.id === preset.id || classroom.name === preset.name);
    const seed = index >= 0 ? data.classrooms[index] : {};
    const merged = { ...seed, ...preset };
    if (Array.isArray(preset.folderPaths) && preset.folderPaths.length === 0 && seed.folderPaths?.length) {
      merged.folderPaths = preset.folderPaths;
    }
    const classroom = normalizeClassroom(merged);
    if (index < 0) data.classrooms.push(classroom);
    else data.classrooms[index] = classroom;
  }
  if (data.classrooms.some(classroom => classroom.id === legacy.activeModeId)) data.activeClassroomId = legacy.activeModeId;
  if (data.classrooms.some(classroom => classroom.id === legacy.lastModeId)) data.lastClassroomId = legacy.lastModeId;
  else if (!data.classrooms.some(classroom => classroom.id === data.lastClassroomId)) data.lastClassroomId = data.classrooms[0]?.id ?? null;
  return data;
}

function mergeStudyStats(local, remote) {
  // Merge a manual correction as a unit, including negative offsets.
  if (local?.offset != null && remote?.offset != null && local.id && remote.id) {
    return local.at === remote.at ? (local.id > remote.id ? local : remote) :
      (local.at > remote.at ? local : remote);
  }
  if (local?.sessions && typeof remote === 'number') return local;
  if (typeof local === 'number' && typeof remote === 'number') return Math.max(local, remote);
  if (local && remote && typeof local === 'object' && typeof remote === 'object') {
    const result = { ...local };
    for (const [key, value] of Object.entries(remote)) {
      if (!['__proto__', 'constructor', 'prototype'].includes(key)) {
        result[key] = mergeStudyStats(Object.hasOwn(local, key) ? local[key] : undefined, value);
      }
    }
    return result;
  }
  return remote ?? local;
}

function mergeAuthSessions(local = {}, remote = {}) {
  if (!local || typeof local !== 'object') return remote && typeof remote === 'object' ? structuredClone(remote) : {};
  if (!remote || typeof remote !== 'object') return structuredClone(local);
  const out = structuredClone(local);
  for (const [domain, entry] of Object.entries(remote)) {
    if (!entry || typeof entry !== 'object') continue;
    const prev = out[domain];
    if (!prev || (entry.updatedAt || 0) >= (prev.updatedAt || 0)) {
      out[domain] = structuredClone(entry);
    }
  }
  return out;
}

function mergeClassroom(local, remote) {
  if (!local) return normalizeClassroom(remote);
  if (!remote) return normalizeClassroom(local);
  const merged = normalizeClassroom({ ...local, ...remote });
  for (const key of ['savedLayout', 'manualLayout', 'normalLayout']) {
    const l = local[key], r = remote[key];
    if (l && r && (l.updatedAt || 0) > (r.updatedAt || 0)) {
      merged[key] = structuredClone(l);
    } else if (l && !r) {
      merged[key] = structuredClone(l);
    }
  }
  if (local.bookLayouts || remote.bookLayouts) {
    const bookLayouts = { ...local.bookLayouts, ...remote.bookLayouts };
    for (const [bKey, lBook] of Object.entries(local.bookLayouts || {})) {
      const rBook = remote.bookLayouts?.[bKey];
      if (!lBook || !rBook) continue;
      const mergedBook = { ...lBook, ...rBook };
      for (const layoutKey of ['savedLayout', 'manualLayout', 'normalLayout']) {
        const lLay = lBook[layoutKey], rLay = rBook[layoutKey];
        if (lLay && rLay && (lLay.updatedAt || 0) > (rLay.updatedAt || 0)) {
          mergedBook[layoutKey] = structuredClone(lLay);
        } else if (lLay && !rLay) {
          mergedBook[layoutKey] = structuredClone(lLay);
        }
      }
      bookLayouts[bKey] = mergedBook;
    }
    merged.bookLayouts = bookLayouts;
  }
  const pdfStates = { ...local.pdfStates, ...remote.pdfStates };
  for (const [file, lState] of Object.entries(local.pdfStates || {})) {
    const rState = remote.pdfStates?.[file];
    if (lState && rState && (lState.updatedAt || 0) > (rState.updatedAt || 0)) {
      pdfStates[file] = structuredClone(lState);
    }
  }
  merged.pdfStates = pdfStates;
  return merged;
}

class PathFilter {
  constructor(folderPaths = [], filePaths = []) {
    this.folders = new Set(folderPaths);
    this.visible = new Set(['', '/', ...folderPaths, ...filePaths]);
    for (const path of [...this.visible]) {
      for (let index = path.indexOf('/'); index > 0; index = path.indexOf('/', index + 1)) {
        this.visible.add(path.slice(0, index));
      }
    }
  }

  isVisible(path) {
    if (this.visible.has(path)) return true;
    for (let index = path.lastIndexOf('/'); index > 0; index = path.lastIndexOf('/', index - 1)) {
      if (this.folders.has(path.slice(0, index))) return true;
    }
    return this.folders.has('/') || this.folders.has('');
  }
}

class ShakthiStore {
  constructor(plugin) {
    this.plugin = plugin;
    this.data = structuredClone(DEFAULT_DATA);
    this.pendingSave = Promise.resolve();
  }

  async load() {
    const data = await this.plugin.loadData();
    if (data != null) return this.mergeExternalData(data);
    const { vault } = this.plugin.app;
    const legacyPath = (vault.configDir || '.obsidian') + '/plugins/focus-modes/data.json';
    const legacy = await vault.adapter.exists(legacyPath)
      ? JSON.parse(await vault.adapter.read(legacyPath)) : null;
    this.data = migrateFocusModes(legacy);
    await this.save();
    return this.data;
  }

  save() {
    const snapshot = structuredClone(this.data);
    const write = this.pendingSave.catch(() => {}).then(() => this.plugin.saveData(snapshot));
    this.pendingSave = write;
    return write;
  }

  mergeExternalData(incomingData) {
    if (!incomingData || typeof incomingData !== 'object') return this.data;
    const incoming = structuredClone(incomingData);
    // Read the original Sync format, but write only the classroom schema.
    for (const [oldKey, key] of Object.entries({
      bundles: 'classrooms', activeBundleId: 'activeClassroomId', lastBundleId: 'lastClassroomId',
    })) {
      if (Object.hasOwn(incoming, oldKey) && !Object.hasOwn(incoming, key)) incoming[key] = incoming[oldKey];
      delete incoming[oldKey];
    }
    const localById = new Map((this.data?.classrooms || []).filter(c => c?.id).map(c => [c.id, c]));
    const data = { ...this.data, ...incoming };
    data.classrooms = (Array.isArray(data.classrooms) ? data.classrooms : [])
      .filter(classroom => classroom?.id)
      .map(classroom => mergeClassroom(localById.get(classroom.id), classroom));
    data.siteLogins = Array.isArray(data.siteLogins) ? data.siteLogins : [];
    for (const site of data.siteLogins) {
      if (site.domain === 'manning.com' && site.loginUrl === 'https://login.manning.com/login') site.loginUrl = '';
    }
    data.studyStats = mergeStudyStats(this.data.studyStats, incoming.studyStats);
    data.syncedAuthSessions = mergeAuthSessions(this.data.syncedAuthSessions, incoming.syncedAuthSessions);
    if (!data.classrooms.some(classroom => classroom.id === data.activeClassroomId)) data.activeClassroomId = null;
    if (!data.classrooms.some(classroom => classroom.id === data.lastClassroomId)) data.lastClassroomId = null;
    this.data = data;
    return data;
  }

  getClassroom(classroomId) {
    return this.data.classrooms.find(classroom => classroom.id === classroomId) ?? null;
  }

  getSiteLoginForUrl(url) {
    let host;
    try {
      const parsed = new URL(url);
      if (!['https:', 'http:'].includes(parsed.protocol)) return null;
      host = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
    return this.data.siteLogins.filter(site => site.enabled !== false && typeof site.domain === 'string')
      .map(site => [site, site.domain.trim().toLowerCase().replace(/^\./, '')])
      .filter(([, domain]) => domain && (host === domain || host.endsWith('.' + domain)))
      .sort(([, a], [, b]) => b.length - a.length)[0]?.[0] ?? null;
  }
}

module.exports = { ShakthiStore, PathFilter, DEFAULT_DATA, normalizeClassroom, migrateFocusModes };
