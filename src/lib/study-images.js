const { createHash } = require('node:crypto');
const { fileURLToPath } = require('node:url');
const fs = require('node:fs/promises');
const { ROOT } = require('./book-notes');

async function saveStudyImage(vault, note, bytes, ext = 'png') {
  const folder = note.path.slice(0, note.path.lastIndexOf('/') + 1) + 'media';
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
  const path = folder + '/image-' + hash + '.' + ext;
  if (!await vault.adapter.exists(folder)) {
    try { await vault.createFolder(folder); }
    catch (error) { if (!await vault.adapter.exists(folder)) throw error; }
  }
  if (!await vault.adapter.exists(path)) {
    try { await vault.createBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }
    catch (error) { if (!await vault.adapter.exists(path)) throw error; }
  }
  return path;
}

function localImage(text) {
  const match = /^!\[([^\]\n]*)\]\(<?(file:\/\/\/[^\r\n<>]+\.(?:png|jpe?g|gif|webp|bmp|avif))>?\)$/i.exec(text.trim());
  if (!match) return null;
  try {
    return { path: fileURLToPath(match[2]), label: match[1] };
  } catch { return null; }
}

// A rich clipboard can contain only an <img> tag. Never discard surrounding text.
function singleImageHtml(html) {
  if (!html) return null;
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content;
  const img = root.querySelector('img');
  if (!img || root.textContent.trim() || root.querySelectorAll('img').length !== 1 ||
      root.querySelector('script,style,svg,iframe,video,audio,object')) return null;
  const width = img.getAttribute('width') || '';
  return localImage('![' + (/^\d+$/.test(width) ? width : '') + '](' + img.getAttribute('src') + ')');
}

function extension(bytes) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpg';
  if (/^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) return 'gif';
  if (bytes.toString('latin1', 0, 2) === 'BM') return 'bmp';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (/^ftypavi[fs]$/.test(bytes.toString('latin1', 4, 12))) return 'avif';
  throw Error('Could not verify the pasted image.');
}

function installStudyImages(plugin) {
  const { vault, workspace } = plugin.app;
  plugin.registerEvent(workspace.on('editor-paste', (event, editor, info) => {
    const data = event.clipboardData;
    const note = info?.file;
    if (!data || event.defaultPrevented || !note || note.extension !== 'md') return;
    if (!note.path.startsWith(ROOT + '/') && !(plugin.getActiveClassroom() &&
        plugin.layout.getActiveLeftMarkdownLeaf()?.view?.editor === editor)) return;
    const files = Array.from(data.files);
    const text = data.getData('text/plain');
    const local = localImage(text) || (!text.trim() && singleImageHtml(data.getData('text/html')));
    if (files.length) {
      if (!files.every(file => /^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(file.type))) return;
      if (text.trim() && !local && !/^(https?|file):\/\/\S+$/.test(text.trim())) return;
    } else if (!local) return;

    event.preventDefault();
    const path = note.path;
    const original = editor.getValue();
    const from = editor.getCursor('from'), to = editor.getCursor('to');
    const check = () => {
      if (plugin.unloading || info.file !== note || note.path !== path || editor.getValue() !== original ||
          !workspace.getLeavesOfType('markdown').some(l => l.view.file === note && l.view.editor === editor)) {
        throw Error('The note changed. Paste the image again.');
      }
    };
    plugin.run(async () => {
      const links = [];
      for (const file of files.length ? files : [null]) {
        if (!file && !(await fs.lstat(local.path)).isFile()) throw Error('Choose a local image file.');
        const bytes = file ? Buffer.from(await file.arrayBuffer()) : await fs.readFile(local.path);
        check();
        const saved = await saveStudyImage(vault, note, bytes, extension(bytes));
        const label = local?.label || '';
        if (!label || /^\d+(x\d+)?$/.test(label)) {
          links.push('![[' + saved + (label ? '|' + label : '') + ']]');
          continue;
        }
        links.push('![' + label + '](' + encodeURI(saved).replaceAll('#', '%23').replaceAll('(', '%28').replaceAll(')', '%29') + ')');
      }
      check();
      editor.replaceRange(links.join('\n'), from, to);
    });
  }));
}

module.exports = { installStudyImages, saveStudyImage, localImage, extension };
