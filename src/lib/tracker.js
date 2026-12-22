const { randomUUID } = require('node:crypto');

const LOG_HEADING = '## Shakthi Study Log';
const ACTIVITY_EVENTS = ['keydown', 'mousedown', 'wheel', 'touchstart'];
const IDLE_MS = 180_000;
const SYNC_SECONDS = 60;

const { localDateKey, fileMaterial, webMaterial, recordMaterial } = require('./history');

function count(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function recordedSeconds(entry) {
  if (!entry?.sessions) return count(entry?.seconds ?? entry);
  return Object.values(entry.sessions).reduce((total, seconds) => total + count(seconds),
    count(entry.legacySeconds));
}

function totalSeconds(entry) {
  return count(recordedSeconds(entry) + (entry?.correction?.offset || 0));
}

function upsertStudyLogSection(markdown, rows) {
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n';
  const bom = markdown.startsWith('\uFEFF') ? '\uFEFF' : '';
  const lines = markdown.slice(bom.length).split(/\r?\n/);
  const section = [LOG_HEADING, '', ...rows].join(newline).trimEnd();
  let start = -1;
  let fence;
  let frontmatter = /^---[ \t]*$/.test(lines[0]);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (frontmatter) {
      if (index > 0 && /^(---|\.\.\.)[ \t]*$/.test(line)) frontmatter = false;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined;
      }
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?$/.exec(line);
    const title = heading?.[2]?.replace(/[ \t]+#+[ \t]*$/, '').trim();
    if (start === -1) {
      if (heading?.[1] === '##' && title === 'Shakthi Study Log') start = index;
    } else {
      const setext = /^ {0,3}\w/.test(line) && /^ {0,3}(=+|-+)[ \t]*$/.test(lines[index + 1] || '');
      if ((heading && heading[1].length <= 2) || setext) {
        return bom + [...lines.slice(0, start), section, '', ...lines.slice(index)].join(newline);
      }
    }
  }
  if (start !== -1) {
    return bom + [...lines.slice(0, start), section, ''].join(newline);
  }
  if (!rows.length) return markdown;
  const separator = !markdown || markdown.endsWith(newline.repeat(2)) ? ''
    : markdown.endsWith(newline) ? newline : newline.repeat(2);
  return markdown + separator + section + newline;
}

function markdownText(value) {
  return String(value).replace(/\s+/g, ' ').trim()
    .replace(/[\\`*_{}\[\]()<>~|&#]/g, '\\$&');
}

async function updateDailyNote(vault, path, rows) {
  let file = vault.getAbstractFileByPath(path);
  if (!file) {
    if (!rows.length) return;
    const folders = path.split('/').slice(0, -1);
    let parent = '';
    for (const folder of folders) {
      parent = parent ? parent + '/' + folder : folder;
      if (vault.getAbstractFileByPath(parent)) continue;
      try {
        await vault.createFolder(parent);
      } catch (error) {
        if (!vault.getAbstractFileByPath(parent)) throw error;
      }
    }
    try {
      await vault.create(path, upsertStudyLogSection('', rows));
      return;
    } catch (error) {
      file = vault.getAbstractFileByPath(path);
      if (!file) throw error;
    }
  }
  await vault.process(file, markdown => upsertStudyLogSection(markdown, rows));
}

class StudyTracker {
  constructor(plugin) {
    this.plugin = plugin;
    this.lastActivityAt = Date.now();
    this.sessionId = randomUUID();
    this.bars = new Set();
    this.dirtyDates = new Set();
    this.accruedSeconds = 0;
    this.pendingSync = Promise.resolve();
    this.recordActivity = this.recordActivity.bind(this);
  }

  start() {
    if (this.interval != null) return;
    const { workspace } = this.plugin.app;
    this.activityRoot = workspace.containerEl || globalThis.document;
    for (const event of ACTIVITY_EVENTS) {
      this.activityRoot?.addEventListener(event, this.recordActivity, { capture: true, passive: true });
    }
    this.leafEvent = workspace.on('active-leaf-change', this.recordActivity);
    this.plugin.registerEvent?.(workspace.on('editor-change', (_editor, info) => {
      this.noteEdited(info?.file?.path);
      this.plugin.bookNotes?.recordEdit(info?.file).catch(error => console.warn('[Shakthi] Study date not saved', error));
    }));
    this.activeClassroomId = this.plugin.getActiveClassroom()?.id;
    this.recordActivity();
    this.interval = setInterval(() => this.tick(), 1000);
  }

  stop() {
    if (this.interval == null) return;
    clearInterval(this.interval);
    this.interval = null;
    for (const event of ACTIVITY_EVENTS) {
      this.activityRoot?.removeEventListener(event, this.recordActivity, true);
    }
    this.plugin.app.workspace.offref(this.leafEvent);
    this.bars.clear();
    if (this.dirtyDates.size) this.flush();
  }

  recordActivity() {
    this.lastActivityAt = Date.now();
  }

  isStudying() {
    return !!this.plugin.getActiveClassroom() && this.canStudy(Date.now());
  }

  canStudy(now) {
    if (this.plugin.webviewManager?.isAnyVideoPlaying() === true) return true;
    if (now - this.lastActivityAt >= IDLE_MS) return false;
    const view = this.plugin.app.workspace.activeLeaf?.view;
    if (!view?.file?.path) return true;
    const room = this.plugin.getActiveClassroom();
    return !!room && !!fileMaterial(room, view.file.path);
  }

  getTodaySeconds(classroomId) {
    return this.getSeconds(localDateKey(new Date()), classroomId);
  }

  getSeconds(dateKey, classroomId) {
    const entry = this.plugin.store.data.studyStats?.[dateKey]?.[classroomId];
    const seconds = totalSeconds(entry);
    if (entry?.sessions) entry.seconds = seconds;
    return seconds;
  }

  async correctTime(dateKey, classroomId, seconds) {
    const room = this.plugin.store.getClassroom(classroomId);
    if (!room || !Number.isInteger(seconds) || seconds < 0 || seconds > 86400 ||
        dateKey > localDateKey(new Date())) throw new Error('Invalid study time');
    const entry = this.dayEntry(dateKey, room);
    // Keep device counters monotonic. Only time accrued after the edit adds to the new total.
    entry.correction = {
      at: Math.max(Date.now(), (entry.correction?.at || 0) + 1),
      id: randomUUID(), offset: seconds - recordedSeconds(entry),
    };
    entry.seconds = seconds;
    this.block = null;
    this.dirtyDates.add(dateKey);
    await this.syncToDailyNote();
  }

  dayEntry(dateKey, classroom) {
    const data = this.plugin.store.data;
    data.studyStats ||= {};
    const day = data.studyStats[dateKey] ||= {};
    const previous = Object.hasOwn(day, classroom.id) ? day[classroom.id] : undefined;
    if (previous?.sessions) return previous;
    const entry = { ...previous, legacySeconds: totalSeconds(previous), sessions: {} };
    Object.defineProperty(day, classroom.id, { value: entry, writable: true, enumerable: true, configurable: true });
    return entry;
  }

  noteEdited(path) {
    const room = this.plugin.getActiveClassroom();
    if (!room || !path?.endsWith('.md')) return;
    const now = Date.now();
    const day = localDateKey(new Date(now));
    // Skip repeat keystrokes without fetching note contents or scanning the vault.
    const key = [day, room.id, path].join('|');
    if (key === this.lastEditKey && now - this.lastEditAt < 5000) return;
    const item = fileMaterial(room, path);
    if (!item) return;
    this.lastEditKey = key;
    this.lastEditAt = now;
    recordMaterial(this.dayEntry(day, room), item, now, true);
    this.dirtyDates.add(day);
    this.plugin.explorer?.refreshActivity?.();
  }

  trackSession(entry, room, now) {
    if (!this.block || this.block.room !== room.id || now - this.block.last > 5000) {
      this.block = { id: randomUUID(), room: room.id };
    }
    this.block.last = now;
    const blocks = entry.blocks ||= {};
    const block = blocks[this.block.id] ||= { start: now, seconds: 0 };
    block.seconds++;
    block.end = now;
    const goal = room.dailyGoal;
    if (goal && (entry.goal?.text !== goal.text || entry.goal?.target !== goal.targetMinutes ||
        entry.goal?.complete !== (goal.completedDate === this.dateKey))) {
      entry.goal = { text: goal.text, target: goal.targetMinutes, complete: goal.completedDate === this.dateKey };
    }
    const active = this.plugin.app.workspace.activeLeaf?.view;
    const manager = this.plugin.webviewManager;
    const playing = [...(manager?.views || []), ...(manager?.native?.values() || [])]
      .find(v => v.videoPlaying && v.state?.classroomId === room.id);
    const view = playing || (active?.getViewType?.() === 'webviewer' ? manager.readerFor(active) : active);
    // Cache the guest title between navigations. The webview already reports URL changes.
    if (view?.wv && view.ready) {
      const key = view.urlInput?.value || view.currentUrl?.();
      if (this.webCache?.view !== view || this.webCache.key !== key || this.webCache.room !== room ||
          now - this.webCache.time >= 15000) {
        this.webCache = { view, key, room, time: now, item: webMaterial(room, view) };
      }
      recordMaterial(entry, this.webCache.item, now);
    } else {
      recordMaterial(entry, fileMaterial(room, view?.file?.path), now);
    }
  }

  tick() {
    const now = Date.now();
    const dateKey = localDateKey(new Date(now));
    const classroom = this.plugin.getActiveClassroom();
    const exited = this.activeClassroomId != null && this.activeClassroomId !== classroom?.id;
    this.activeClassroomId = classroom?.id;
    const newDay = this.dateKey && this.dateKey !== dateKey && this.dirtyDates.has(this.dateKey);
    this.dateKey = dateKey;

    const studying = !!classroom && this.canStudy(now);
    if (studying) {
      const entry = this.dayEntry(dateKey, classroom);
      this.trackSession(entry, classroom, now);
      entry.sessions[this.sessionId] = count(entry.sessions[this.sessionId]) + 1;
      entry.seconds = totalSeconds(entry);
      this.dirtyDates.add(dateKey);
      this.accruedSeconds++;
      if (entry.seconds % 60 === 0 || entry.seconds === 1) this.plugin.explorer?.refreshActivity?.();
    } else {
      this.block = null;
    }
    if (exited || newDay || this.accruedSeconds >= SYNC_SECONDS) this.flush();
    for (const bar of this.bars) {
      if (bar.element.isConnected === false) this.bars.delete(bar);
      else this.updateBar(bar, dateKey, studying);
    }
  }

  flush() {
    this.syncToDailyNote().catch(error => console.error('[Shakthi] Could not sync study log', error));
  }

  renderStudyBar(containerEl, classroom) {
    const element = containerEl.createDiv({ cls: 'shakthi-study-bar' });
    const dot = element.createSpan({ cls: 'shakthi-study-dot' });
    dot.style.display = 'inline-block';
    dot.style.width = dot.style.height = '0.5em';
    dot.style.borderRadius = '50%';
    const badge = element.createSpan({ cls: 'shakthi-study-badge' });
    const checkbox = element.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Complete today’s study goal' } });
    const input = element.createEl('input', { type: 'text', attr: { 'aria-label': 'Daily study goal', placeholder: 'Daily study goal' } });
    checkbox.dataset.shakthiControl = 'study-complete';
    input.dataset.shakthiControl = 'study-goal';
    const progress = element.createEl('progress', { attr: { 'aria-label': 'Daily study time' } });
    const bar = { element, dot, badge, progress, checkbox, input, classroomId: classroom.id };
    const editGoal = (key, value) => {
      const current = this.plugin.store.getClassroom(classroom.id);
      if (!current) return;
      current.dailyGoal ||= { text: '', targetMinutes: 0, completedDate: null };
      current.dailyGoal[key] = value;
      const today = localDateKey(new Date());
      const goal = current.dailyGoal;
      this.dayEntry(today, current).goal = { text: goal.text, target: goal.targetMinutes, complete: goal.completedDate === today };
      this.flush();
    };
    checkbox.onchange = () => editGoal('completedDate', checkbox.checked ? localDateKey(new Date()) : null);
    input.onchange = () => editGoal('text', input.value);
    badge.title = 'Click or right-click to set daily target minutes';
    badge.style.cursor = 'pointer';
    const promptTarget = event => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      this.promptTargetMinutes(classroom, element.ownerDocument);
    };
    badge.onclick = promptTarget;
    badge.oncontextmenu = promptTarget;
    this.bars.add(bar);
    this.updateBar(bar, localDateKey(new Date()), this.isStudying());
    return element;
  }

  promptTargetMinutes(classroom, doc = globalThis.document) {
    const current = this.plugin.store.getClassroom(classroom.id);
    if (!current) return;
    let Modal;
    try { ({ Modal } = require('obsidian')); } catch {}
    const saveTarget = val => {
      const minutes = Math.max(0, Math.min(1440, Math.floor(Number(val)) || 0));
      current.dailyGoal ||= { text: '', targetMinutes: 0, completedDate: null };
      current.dailyGoal.targetMinutes = minutes;
      const today = localDateKey(new Date());
      const goal = current.dailyGoal;
      this.dayEntry(today, current).goal = { text: goal.text, target: goal.targetMinutes, complete: goal.completedDate === today };
      for (const bar of this.bars) {
        if (bar.classroomId === current.id) this.updateBar(bar, today, this.isStudying());
      }
      this.flush();
    };
    if (typeof Modal === 'function' && this.plugin.app) {
      const modal = new Modal(this.plugin.app);
      modal.setTitle('Daily study target (minutes)');
      const form = modal.contentEl.createEl('form');
      const input = form.createEl('input', {
        attr: { type: 'number', min: '0', max: '1440', value: String(current.dailyGoal?.targetMinutes ?? 45), 'aria-label': 'Daily target minutes' },
      });
      input.style.cssText = 'width:100%;margin-bottom:12px';
      const actions = form.createDiv({ cls: 'modal-button-container' });
      actions.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).onclick = () => modal.close();
      actions.createEl('button', { text: 'Save', cls: 'mod-cta', attr: { type: 'submit' } });
      form.onsubmit = event => {
        event.preventDefault();
        saveTarget(input.value);
        modal.close();
      };
      modal.open();
      input.focus();
      input.select();
      return;
    }
    const promptFn = doc?.defaultView?.prompt ?? globalThis.prompt;
    if (promptFn) {
      const ans = promptFn('Daily study target in minutes:', String(current.dailyGoal?.targetMinutes ?? 45));
      if (ans !== null) saveTarget(ans);
    }
  }

  updateBar(bar, dateKey, studying) {
    const { element, dot, badge, checkbox, input, classroomId } = bar;
    const goal = this.plugin.store.getClassroom(classroomId)?.dailyGoal;
    const active = this.plugin.getActiveClassroom()?.id === classroomId;
    dot.classList.toggle('is-studying', active && studying);
    dot.classList.toggle('is-idle', active && !studying);
    const color = studying ? 'var(--color-green, green)' : 'var(--color-yellow, gold)';
    dot.style.backgroundColor = active ? color : '';
    dot.setAttribute('aria-label', active ? studying ? 'Studying' : 'Idle' : 'Inactive');
    const seconds = this.getSeconds(dateKey, classroomId);
    const target = count(goal?.targetMinutes);
    bar.progress.hidden = !target;
    bar.progress.max = target * 60 || 1;
    bar.progress.value = seconds;
    const label = Math.floor(seconds / 60) + (target ? ' / ' + target : '') + ' min';
    if (badge.textContent !== label) badge.textContent = label;
    checkbox.checked = goal?.completedDate === dateKey;
    if (element.ownerDocument.activeElement !== input) input.value = goal?.text ?? '';
  }

  syncToDailyNote() {
    const today = localDateKey(new Date());
    this.dirtyDates.add(today);
    this.accruedSeconds = 0;
    const write = this.pendingSync.catch(() => {}).then(async () => {
      const dates = [...new Set([...this.dirtyDates, today])];
      this.dirtyDates.clear();
      try {
        // Recalculate the cached totals after the store has merged remote session counters.
        for (const dateKey of Object.keys(this.plugin.store.data.studyStats || {})) {
          for (const classroomId of Object.keys(this.plugin.store.data.studyStats[dateKey] || {})) {
            this.getSeconds(dateKey, classroomId);
          }
        }
        await this.plugin.store.save();
        const { vault } = this.plugin.app;
        const configPath = (vault.configDir || '.obsidian') + '/daily-notes.json';
        const config = await vault.adapter.exists(configPath)
          ? JSON.parse(await vault.adapter.read(configPath)) : null;
        for (const dateKey of dates) {
          const folder = (config?.folder ?? 'daily').split('/').filter(Boolean).join('/');
          const format = config?.format || 'YYYY-MM-DD';
          const filename = format === 'YYYY-MM-DD' ? dateKey
            : (globalThis.moment || require('obsidian').moment)(dateKey, 'YYYY-MM-DD').format(format);
          const path = [folder, filename + '.md'].filter(Boolean).join('/');
          const data = this.plugin.store.data;
          const day = data.studyStats?.[dateKey] || {};
          const classrooms = new Map(data.classrooms.map(classroom => [classroom.id, classroom]));
          for (const id of Object.keys(day)) {
            if (!classrooms.has(id)) classrooms.set(id, { id, name: id });
          }
          const rows = [];
          for (const classroom of classrooms.values()) {
            const seconds = this.getSeconds(dateKey, classroom.id);
            const goal = classroom.dailyGoal;
            const completed = goal?.completedDate === dateKey;
            if (!seconds && !completed && (dateKey !== today || !(goal?.text || goal?.targetMinutes))) continue;
            const target = goal?.targetMinutes ? ' / ' + goal.targetMinutes + 'm' : '';
            rows.push('- [' + (completed ? 'x' : ' ') + '] ' + markdownText(classroom.name)
              + ' — ' + Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's' + target
              + (goal?.text ? ' — ' + markdownText(goal.text) : ''));
          }
          await updateDailyNote(vault, path, rows);
        }
      } catch (error) {
        for (const date of dates) this.dirtyDates.add(date);
        throw error;
      }
    });
    this.pendingSync = write;
    return write;
  }
}

module.exports = { StudyTracker, upsertStudyLogSection };
