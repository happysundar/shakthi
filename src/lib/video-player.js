const { setIcon, Notice } = require('obsidian');
const { formatTimestamp } = require('./memory');

// Obsidian's app:// video URL taints a canvas. Decode the requested frame
// from a short-lived, same-origin blob without disturbing playback.
async function localFrame(app, video, note, seconds) {
  const link = video.parentElement.getAttribute('src')?.split('#')[0];
  const file = link && app.metadataCache.getFirstLinkpathDest(link, note.path);
  if (!file || !/^(mp4|mov|webm|m4v|ogv|mkv)$/i.test(file.extension)) throw Error('Cannot locate the embedded video.');
  if (file.stat.size > 128 * 1024 * 1024) throw Error('Stamp supports local videos up to 128 MB.');
  const doc = video.ownerDocument;
  const frame = doc.createElement('video');
  frame.muted = true;
  const url = URL.createObjectURL(new Blob([await app.vault.readBinary(file)]));
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(Error('Could not decode the video frame.'));
      timeout = setTimeout(fail, 15000);
      frame.onerror = fail;
      frame.onloadedmetadata = () => { frame.currentTime = seconds; };
      frame.onseeked = resolve;
      frame.src = url;
    });
    const canvas = doc.createElement('canvas');
    canvas.width = frame.videoWidth;
    canvas.height = frame.videoHeight;
    canvas.getContext('2d').drawImage(frame, 0, 0);
    return await new Promise(resolve => canvas.toBlob(resolve));
  } finally {
    clearTimeout(timeout);
    frame.onerror = frame.onloadedmetadata = frame.onseeked = null;
    frame.removeAttribute('src');
    frame.load();
    URL.revokeObjectURL(url);
  }
}

async function stamp(plugin, video) {
  const { workspace, vault } = plugin.app;
  const leaf = workspace.getLeavesOfType('markdown').find(l => l.view.containerEl.contains(video));
  const note = leaf?.view.file;
  if (!note || video.readyState < 2) throw Error('Load a video frame first.');
  const time = formatTimestamp(video.currentTime);
  const png = await localFrame(plugin.app, video, note, video.currentTime);
  if (!png) throw Error('Unable to capture this frame.');
  const path = await plugin.memory.writeVideoImage(note, Buffer.from(await png.arrayBuffer()));
  await vault.process(note, text => text + '\n\n![[' + path + '|450]]\n' + time + '\n');
  new Notice('Frame added to the end of ' + note.basename);
}

function mount(plugin, video) {
  const host = video.parentElement;
  const doc = video.ownerDocument;
  const controller = new AbortController();
  const on = (el, name, fn) => el.addEventListener(name, fn, { signal: controller.signal });
  const bar = doc.createElement('div');
  bar.className = 'sh-video-controls';
  bar.contentEditable = 'false';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Video controls');
  function element(parent, tag, label) {
    const el = doc.createElement(tag);
    if (label) {
      el.title = label;
      el.setAttribute('aria-label', label);
    }
    parent.append(el);
    return el;
  }
  const timeline = element(bar, 'div');
  const actions = element(bar, 'div');
  function button(label, icon, fn, text = '') {
    const el = element(actions, 'button', label);
    el.type = 'button';
    if (icon) setIcon(el, icon);
    if (text) el.append(text);
    on(el, 'click', () => plugin.run(fn));
    return el;
  }
  function range(parent, label, step, fn) {
    const el = element(parent, 'input', label);
    el.type = 'range';
    el.min = 0;
    el.max = 1;
    el.step = step;
    on(el, 'input', () => fn(el.valueAsNumber));
    return el;
  }
  function toggle(el, label, icon) {
    el.title = label;
    el.setAttribute('aria-label', label);
    setIcon(el, icon);
  }
  const elapsed = element(timeline, 'span');
  const seek = range(timeline, 'Seek', 0.1, value => { video.currentTime = value; });
  const total = element(timeline, 'span');
  const back = button('Back 10 seconds', 'rotate-ccw', () => { video.currentTime = Math.max(0, video.currentTime - 10); }, '10');
  const play = button('Play', 'play', () => video.paused ? video.play() : video.pause());
  play.className = 'sh-video-play';
  const forward = button('Forward 10 seconds', 'rotate-cw', () => { video.currentTime = Math.min(video.duration, video.currentTime + 10); }, '10');
  const capture = button('Stamp frame at end of note', 'camera', () => stamp(plugin, video), 'Stamp');
  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const speed = button('Playback speed', null, () => {
    video.playbackRate = speeds[(speeds.indexOf(video.playbackRate) + 1) % speeds.length];
  });
  const mute = button('Mute', 'volume-2', () => {
    if (!video.volume) { video.volume = 1; video.muted = false; }
    else video.muted = !video.muted;
  });
  const volume = range(actions, 'Volume', 0.01, value => {
    video.volume = value;
    video.muted = false;
  });
  const full = button('Full screen', 'maximize', () =>
    doc.fullscreenElement === host ? doc.exitFullscreen() : host.requestFullscreen());
  full.hidden = !doc.fullscreenEnabled;
  function updateTime() {
    const ready = Number.isFinite(video.duration) && video.duration > 0;
    back.disabled = forward.disabled = seek.disabled = !ready;
    capture.disabled = video.readyState < 2;
    seek.max = ready ? video.duration : 1;
    seek.value = video.currentTime;
    elapsed.textContent = formatTimestamp(video.currentTime);
    seek.setAttribute('aria-valuetext', elapsed.textContent);
    total.textContent = ready ? formatTimestamp(video.duration) : '--:--';
  }
  function playback() {
    toggle(play, video.paused ? 'Play' : 'Pause', video.paused ? 'play' : 'pause');
    speed.textContent = video.playbackRate + '×';
  }
  function audio() {
    volume.value = video.muted ? 0 : video.volume;
    const silent = video.muted || !video.volume;
    toggle(mute, silent ? 'Unmute' : 'Mute', silent ? 'volume-x' : 'volume-2');
  }
  for (const event of ['timeupdate', 'durationchange', 'loadeddata', 'emptied']) on(video, event, updateTime);
  for (const event of ['play', 'pause', 'ratechange']) on(video, event, playback);
  on(video, 'volumechange', audio);
  on(doc, 'fullscreenchange', () => {
    const active = doc.fullscreenElement === host;
    toggle(full, active ? 'Exit full screen' : 'Full screen', active ? 'minimize' : 'maximize');
  });
  for (const event of ['pointerdown','mousedown','click','dblclick','keydown']) on(bar, event, e => e.stopPropagation());
  on(video, 'click', event => { event.stopPropagation(); play.click(); });
  updateTime();
  playback();
  audio();
  host.append(bar);
  host.classList.add('sh-video-player');
  const native = video.controls;
  video.controls = false;
  return () => {
    controller.abort();
    bar.remove();
    host.classList.remove('sh-video-player');
    video.controls = native;
  };
}

function installVideoPlayer(plugin) {
  if (!globalThis.document || !globalThis.MutationObserver) return;
  const selector = '.workspace-leaf-content[data-type="markdown"] .video-embed > video';
  const mounted = new Map();
  function scan(node) {
    if (node.nodeType !== 1 || !node.isConnected || node.closest('.sh-video-controls')) return;
    const videos = node.matches(selector) ? [node] : node.querySelectorAll(selector);
    for (const video of videos) {
      if (!mounted.has(video)) mounted.set(video, mount(plugin, video));
    }
  }
  const observer = new MutationObserver(records => {
    for (const [video, cleanup] of mounted) {
      if (!video.isConnected || !video.parentElement.classList.contains('sh-video-player')) {
        cleanup();
        mounted.delete(video);
      }
    }
    for (const record of records) for (const node of record.addedNodes) scan(node);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  plugin.register(() => {
    observer.disconnect();
    for (const cleanup of mounted.values()) cleanup();
    mounted.clear();
  });
  scan(document.body);
}

module.exports = { installVideoPlayer };
