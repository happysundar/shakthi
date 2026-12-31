const { setIcon, Notice } = require('obsidian');
const { localDateKey, dayAt, monthSummary, touchItems } = require('./history');

function duration(seconds) {
  if (!seconds) return '0m';
  if (seconds < 60) return '<1m';
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60;
  return [h && h + 'h', m && m + 'm'].filter(Boolean).join(' ');
}

function materialButton(parent, explorer, room, item) {
  const { app, layout } = explorer.plugin;
  const site = item.siteId && room.websites.find(s => s.id === item.siteId);
  const canOpen = site || (item.path && app.vault.getAbstractFileByPath(item.path));
  const open = async () => {
    if (site) return layout.openWebsiteOrPdfInRightPane({ ...site, kind: 'web' });
    if (!app.vault.getAbstractFileByPath(item.path)) return new Notice('File unavailable');
    if (item.kind === 'pdf') return layout.openWebsiteOrPdfInRightPane({ kind: 'pdf', file: item.path, ...room.pdfStates[item.path] });
    if (item.kind === 'file') return app.workspace.openLinkText(item.path, '', 'tab');
    return layout.openNoteOrCanvasInLeftPane(item.path);
  };
  const line = parent.createEl('button', { cls: 'sh-touch-row', attr: { type: 'button' } });
  line.disabled = !canOpen;
  line.title = site ? 'Resume at latest reading position' : item.path || item.title;
  line.onclick = () => explorer.run(open);
  setIcon(line.createSpan({ cls: 'shakthi-btn-icon' }), item.edited ? 'notebook-pen' : item.kind === 'web' ? 'globe' : 'file-text');
  line.createSpan({ text: item.title });
  return line;
}

function appendMaterialSections(parent, explorer, room, items) {
  const notes = items.filter(item => item.edited);
  const reading = items.filter(item => !item.edited);
  for (const [title, section] of [['Notes edited', notes], ['Materials viewed', reading]]) {
    if (!section.length) continue;
    parent.createEl('small', { cls: 'sh-section-label', text: title });
    for (const item of section) materialButton(parent, explorer, room, item);
  }
}

function paintTouchHistory(root, explorer, room, dateKey = localDateKey(new Date())) {
  const { tracker } = explorer.plugin;
  const title = dateKey === localDateKey(new Date()) ? 'Touched today' : 'Touched this day';
  const entry = tracker.plugin.store.data.studyStats?.[dateKey]?.[room.id];
  const items = touchItems(entry);
  root.open = !explorer.closedGroups?.has('Touched today');
  root.ontoggle = () => {
    if (root.isConnected) explorer.closedGroups?.[root.open ? 'delete' : 'add']('Touched today');
  };
  root.replaceChildren();
  const header = root.createEl('summary', { cls: 'sh-touch-header' });
  const icon = header.createSpan({ cls: 'shakthi-btn-icon', attr: { 'aria-hidden': 'true' } });
  setIcon(icon, 'chevron-right');
  header.createEl('strong', { text: title });
  if (items.length) header.createEl('small', { text: String(items.length) });
  const list = root.createDiv({ cls: 'sh-touch-list' });
  if (!items.length) {
    list.createEl('small', { cls: 'sh-touch-empty', text: 'Open a note, book, or video to build today’s list.' });
    return;
  }
  appendMaterialSections(list, explorer, room, items);
}

function renderPanelTouchHistory(containerEl, explorer, room) {
  let root = containerEl.querySelector('.shakthi-touch-history');
  if (!root) root = containerEl.createEl('details', { cls: 'shakthi-touch-history' });
  paintTouchHistory(root, explorer, room);
}

function renderCalendar(root, explorer, room) {
  const { tracker } = explorer.plugin;
  const today = localDateKey(new Date());
  const key = explorer.selectedDate || today;
  const month = key.slice(0, 7);
  const data = monthSummary(tracker, room.id, month, today);
  const date = dayAt(key);
  const format = (key, options) => dayAt(key).toLocaleDateString(undefined, options);
  const label = format(key, { month: 'long', year: 'numeric' });
  const focus = root.contains(root.ownerDocument.activeElement) && root.ownerDocument.activeElement.dataset.calendar;
  const showWeeks = root.querySelector('.sh-trend')?.open;
  const showRooms = root.querySelector('.sh-rooms')?.open;
  root.replaceChildren();
  const controls = new Map();
  const button = (parent, id, name, icon, run) => {
    const el = parent.createEl('button', { attr: { 'aria-label': name } });
    el.dataset.calendar = id;
    controls.set(id, el);
    if (icon) {
      setIcon(el, icon);
      el.title = name;
    }
    el.onclick = () => explorer.run(run);
    return el;
  };
  const jump = target => {
    explorer.selectedDate = target === today ? null : target;
    renderCalendar(root, explorer, room);
  };
  const move = n => {
    const first = new Date(date.getFullYear(), date.getMonth() + n, 1);
    const target = localDateKey(first).slice(0, 7);
    const days = monthSummary(tracker, room.id, target, today).days;
    jump(target === today.slice(0, 7) ? today : (days.filter(d => d.seconds || d.items.length).pop() || days[0]).key);
  };
  const bar = root.createDiv({ cls: 'sh-month' });
  bar.createEl('strong', { text: label });
  button(bar, 'prev', 'Previous month', 'chevron-left', () => move(-1));
  button(bar, 'today', 'Today', null, () => jump(today)).textContent = 'Today';
  button(bar, 'next', 'Next month', 'chevron-right', () => move(1)).disabled = month >= today.slice(0, 7);

  const stats = root.createDiv({ cls: 'sh-month-stats' });
  for (const [value, title] of [[duration(data.total), 'Study time'], [data.count, 'Study days'], [data.streak, 'Day streak']]) {
    const stat = stats.createDiv();
    stat.createEl('strong', { text: String(value) });
    stat.createEl('small', { text: title });
    if (title === 'Day streak') stat.title = 'Consecutive study days through today or the end of this month';
  }

  const grid = root.createDiv({ cls: 'sh-days' });
  for (const name of ['Mo','Tu','We','Th','Fr','Sa','Su']) grid.createSpan({ text: name });
  const details = root.createDiv({ cls: 'sh-day-details', attr: { 'aria-live': 'polite' } });
  const selected = data.days.find(day => day.key === key);
  let displayed;
  const display = day => {
    if (displayed === day) return;
    displayed = day;
    details.replaceChildren();
    const heading = details.createDiv({ cls: 'sh-date-heading' });
    heading.createEl('strong', { text: format(day.key, { weekday: 'short', month: 'short', day: 'numeric' }) });
    heading.createSpan({ text: duration(day.seconds) });
    if (day.key === key && key <= today) {
      button(heading, 'edit-time', 'Edit study time', 'pencil', () =>
        require('./study-options').editTime(explorer, room, key));
    }
    if (day.entry?.correction) details.createEl('small', { text: 'Adjusted total' });
    appendMaterialSections(details, explorer, room, day.items);
    if (!day.items.length) details.createEl('small', { text: day.seconds ? 'No material titles recorded.' : 'No study activity recorded.' });
  };
  for (const [i, day] of data.days.entries()) {
    const notes = day.items.filter(m => m.edited).map(m => m.title);
    const readingCount = day.items.length - notes.length;
    const dateLabel = format(day.key, { weekday: 'short', month: 'short', day: 'numeric' });
    const summary = [
      dateLabel,
      duration(day.seconds),
      notes.length ? `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}` : '',
      readingCount ? `${readingCount} ${readingCount === 1 ? 'material' : 'materials'}` : '',
    ].filter(Boolean).join(' · ');
    const cell = button(grid, day.key, summary, null, () => jump(day.key));
    cell.dataset.tooltipPosition = 'top';
    if (!i) cell.style.gridColumnStart = String(data.offset + 1);
    cell.setAttribute('aria-pressed', String(day.key === key));
    if (day.key === today) cell.setAttribute('aria-current', 'date');
    cell.disabled = day.key > today;
    cell.dataset.level = day.seconds >= 3600 ? '3' : day.seconds >= 1800 ? '2' : day.seconds ? '1' : '0';
    cell.createSpan({ text: String(i + 1) });
    if (day.seconds) cell.createEl('small', { text: day.seconds >= 3600 ? (day.seconds / 3600).toFixed(1) + 'h' : duration(day.seconds) });
    if (notes.length) cell.addClass('has-notes');
  }
  display(selected);
  const trend = root.createEl('details', { cls: 'sh-trend' });
  trend.createEl('summary', { text: 'Weekly study time' });
  trend.open = !!showWeeks;
  const ceiling = Math.max(...data.weeks, 3600);
  const chart = trend.createDiv({ cls: 'sh-week-chart' });
  const values = chart.createDiv({ cls: 'sh-week-vals' });
  const plot = chart.createDiv({ cls: 'sh-week-plot' });
  const bars = plot.createDiv({ cls: 'sh-week-bars' });
  const labels = chart.createDiv({ cls: 'sh-week-labels' });
  const monthShort = format(key, { month: 'short' });
  data.weeks.forEach((seconds, i) => {
    const startDay = Math.max(1, i * 7 - data.offset + 1);
    const endDay = Math.min(data.days.length, (i + 1) * 7 - data.offset);
    const range = startDay === endDay ? String(startDay) : startDay + '–' + endDay;
    const weekDays = data.days.slice(startDay - 1, endDay);
    const isFuture = weekDays.length > 0 && weekDays.every(d => d.key > today);
    const isCurrent = weekDays.some(d => d.key === today);
    const activeDays = weekDays.filter(d => d.seconds > 0).length;
    const state = isFuture ? 'future' : isCurrent ? 'current' : 'past';
    const pct = seconds > 0 ? Math.max(4, Math.min(100, (seconds / ceiling) * 100)) : 0;
    const tipParts = [
      `${monthShort} ${range}`,
      isFuture ? 'Upcoming' : duration(seconds),
      !isFuture && activeDays ? `${activeDays} ${activeDays === 1 ? 'day' : 'days'}` : '',
    ].filter(Boolean);

    const val = values.createSpan({ cls: 'sh-week-val', text: isFuture ? '–' : seconds ? duration(seconds) : '' });
    val.dataset.state = state;

    const col = bars.createDiv({ cls: 'sh-week-col', attr: { 'aria-label': tipParts.join(' · '), 'data-tooltip-position': 'top' } });
    col.dataset.state = state;
    const track = col.createDiv({ cls: 'sh-week-track' });
    const fill = track.createDiv({ cls: 'sh-week-fill' });
    fill.style.height = pct.toFixed(1) + '%';
    const lbl = labels.createSpan({ text: range });
    lbl.dataset.state = state;
  });
  const rooms = explorer.plugin.store.data.classrooms;
  if (rooms.length > 1) {
    const overview = root.createEl('details', { cls: 'sh-trend sh-rooms' });
    overview.open = !!showRooms;
    overview.createEl('summary', { text: 'Study time by classroom' });
    for (const other of rooms) {
      const row = overview.createDiv({ cls: 'sh-date-heading' });
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.createSpan({ text: other.name });
      row.createSpan({ text: duration(data.days.reduce((sum, day) => sum + tracker.getSeconds(day.key, other.id), 0)) });
    }
  }
  if (focus) controls.get(focus)?.focus({ preventScroll: true });
}

module.exports = { renderCalendar, renderPanelTouchHistory, paintTouchHistory };
