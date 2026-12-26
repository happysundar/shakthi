const { youtubeId, downloadLecture } = require('./youtube-download');
const { createHash } = require('node:crypto');

// Electron transfers a complete ArrayBuffer between processes. Bound both sides.
const limit = 128 * 1024 * 1024;

async function readVideo(limit, selection) {
  if (selection !== window.__shakthiVideoSelection) return null;
  const video = window.__shakthiVideoTarget?.deref();
  if (!video?.isConnected || !video.matches('video,a[href]') || video.mediaKeys || video.srcObject) return null;
  const getSource = () => video.matches('a') ? video.href : video.currentSrc || video.src ||
    [...video.querySelectorAll('source[src]')].find(el => /^video\/(mp4|webm|quicktime)\b/i.test(el.type) ||
      /\.(mp4|webm|mov)([?#]|$)/i.test(el.src))?.src;
  const src = getSource();
  if (!/^(https?:|blob:)/.test(src) || /\.(m3u8|mpd)([?#]|$)/i.test(src)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const response = await fetch(src, { signal: controller.signal });
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const binaryFile = (!type || type === 'application/octet-stream') && /\.(mp4|webm|mov)([?#]|$)/i.test(src);
    if (response.status !== 200 || (!binaryFile && !/^video\/(mp4|webm|quicktime)$/.test(type)) ||
        Number(response.headers.get('content-length')) > limit) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
    if (video.mediaKeys || !video.isConnected || getSource() !== src) return null;
    return await new Blob(chunks).arrayBuffer();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function videoType(bytes) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 16 || bytes.byteLength > limit) return null;
  const header = Buffer.from(bytes, 0, 16);
  if (header.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (header.toString('ascii', 4, 8) !== 'ftyp') return null;
  return header.toString('ascii', 8, 12) === 'qt  ' ? 'mov' : 'mp4';
}

function pickVideo() {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.mp4,.webm,.mov';
    input.onchange = () => resolve(input.files[0]);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function embedVideo(app, note, source, check, notify, pick = pickVideo) {
  let bytes;
  if (source) {
    const id = youtubeId(source.guest.getURL?.());
    if (id) {
      const selected = await source.guest.executeJavaScript(
        'window.__shakthiVideoSelection === ' + JSON.stringify(source.selection) +
        ' && window.__shakthiVideoTarget?.deref()?.isConnected === true');
      if (!selected || youtubeId(source.guest.getURL()) !== id) throw Error('Select the lecture again.');
      return downloadLecture(app, note, id, check, notify);
    }
    notify('Copying video into ' + note.basename + '…');
    try { bytes = await source.guest.executeJavaScript(`(${readVideo})(${limit},${JSON.stringify(source.selection)})`); }
    catch { /* Player does not expose a readable file. */ }
    check();
    if (!videoType(bytes)) {
      if (globalThis.navigator?.userActivation?.isActive === false) {
        throw Error('No readable video file up to 128 MB. Use “Embed downloaded video in study note” from the command palette.');
      }
      notify('No readable video file up to 128 MB. Choose a downloaded copy instead.');
    }
  }
  if (!videoType(bytes)) {
    const file = await pick();
    if (!file) return null;
    if (file.size > limit) throw Error('This video exceeds the 128 MB import limit.');
    bytes = await file.arrayBuffer();
  }
  const ext = videoType(bytes);
  if (!ext) throw Error('Choose a valid MP4, WebM or MOV video.');
  check();
  const { vault, fileManager } = app;
  const folder = note.path.slice(0, note.path.lastIndexOf('/') + 1) + 'media';
  if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
  const digest = data => createHash('sha256').update(new Uint8Array(data)).digest('hex');
  const hash = digest(bytes);
  const directory = vault.getAbstractFileByPath(folder);
  let video;
  for (const file of directory.children || []) {
    if (file.extension?.toLowerCase() !== ext || file.stat?.size !== bytes.byteLength) continue;
    check();
    if (digest(await vault.readBinary(file)) === hash) {
      video = file;
      break;
    }
  }
  check();
  if (!video) {
    const base = note.basename.replace(/[\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim() || 'Video';
    let path = folder + '/' + base + '.' + ext;
    for (let i = 2; vault.getAbstractFileByPathInsensitive?.(path) || vault.getAbstractFileByPath(path); i++) {
      path = folder + '/' + base + ' ' + i + '.' + ext;
    }
    video = await vault.createBinary(path, bytes);
  }
  return '!' + fileManager.generateMarkdownLink(video, note.path).replace(/^!/, '');
}

module.exports = { embedVideo, readVideo };
