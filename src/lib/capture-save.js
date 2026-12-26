const fs = require('node:fs');
const path = require('node:path');
const { filename } = require('./book-notes');
const { localDateKey } = require('./history');

function captureDate(name, fallback) {
  const match = name.match(/^Capture-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z-/);
  const date = match && new Date(match[1] + ':' + match[2] + ':' + match[3] + '.' + match[4] + 'Z');
  return date && Number.isFinite(date.getTime()) ? date : new Date(fallback);
}

function suggestedName(title, date) {
  const prefix = title.match(/^chapter\s+\d+\b/i)?.[0] || title || 'Recording';
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join('-');
  let stem = prefix;
  while (Buffer.byteLength(stem) > 210) stem = stem.slice(0, -1);
  return stem + ' - ' + localDateKey(date) + ' ' + time;
}

function destination(notePath, name, exists) {
  const dir = notePath.slice(0, notePath.lastIndexOf('/') + 1) + 'media';
  const stem = filename(name.trim().replace(/\.mp4$/i, ''));
  let number = 1;
  let file = stem + '.mp4';
  while (exists(dir + '/' + file)) file = stem + ' (' + (++number) + ').mp4';
  return { dir, file, path: dir + '/' + file, duplicate: number > 1 };
}

function insertion(text, position, embed) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const front = text.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/);
  let offset = text.length;
  if (position.type === 'top') offset = front?.[0].length || 0;
  if (position.type === 'cursor') offset = position.offset;
  if (position.type === 'heading') {
    const lines = text.split('\n');
    const start = position.start;
    if ((position.snapshot != null && position.snapshot !== text) || lines[start]?.trim() !== position.line || position.end > lines.length)
      throw Error('The heading changed. Choose the note again.');
    offset = position.end == null ? text.length : lines.slice(0, position.end).join('\n').length + 1;
  }
  if (!Number.isInteger(offset) || offset < (front?.[0].length || 0) || offset > text.length)
    throw Error('Choose an insertion point in the body of the note.');
  const before = text.slice(0, offset), after = text.slice(offset);
  const pad = part => !part || /\n\r?\n$/.test(part) ? '' : part.endsWith('\n') ? newline : newline.repeat(2);
  const block = pad(before) + embed + (!after || /^\r?\n/.test(after) ? newline : newline.repeat(2));
  return { offset, block, content: before + block + after };
}

const { remember, readSession, requireSpace, verify } = require('./capture-recovery');
const saving = new Set();

async function saveCapture(options) {
  const { source, journal } = options;
  if (!journal) return commit(options);
  if (saving.has(source)) throw Error('This recording is already being saved.');
  saving.add(source);
  try { return await commit(options); }
  finally { saving.delete(source); }
}

async function commit({ app, source, note, notePath, name, position, check, journal }) {
  const { vault, workspace } = app;
  const current = () => vault.getAbstractFileByPath(notePath);
  function validate() {
    check();
    if (note ? current() !== note : current()) throw Error(note ? 'The destination note moved. Choose it again.' : 'That note already exists.');
  }
  validate();
  const root = await fs.promises.realpath(vault.adapter.getBasePath());
  const media = destination(notePath, name, () => false).dir;
  const parent = await fs.promises.realpath(path.dirname(path.join(root, media)));
  const inside = dir => dir === root || dir.startsWith(root + path.sep);
  if (!inside(parent)) throw Error('Choose a folder inside this vault.');
  if (!vault.getAbstractFileByPath(media)) {
    try { await vault.createFolder(media); }
    catch (error) { if (!vault.getAbstractFileByPath(media)) throw error; }
  }
  const absolute = await fs.promises.realpath(path.join(root, media));
  if (!inside(absolute)) throw Error('The media folder points outside the vault.');
  const occupied = new Set((await fs.promises.readdir(absolute)).map(s => s.normalize().toLowerCase()));
  let dest, output, reused = false;
  const prior = journal && readSession(source);
  if (prior && prior.notePath === notePath && prior.name === name &&
      typeof prior.file === 'string' && path.basename(prior.file) === prior.file &&
      prior.file.endsWith('.mp4') && fs.existsSync(path.join(absolute, prior.file))) {
    output = path.join(absolute, prior.file);
    await verify(source, output);
    dest = { dir: media, file: prior.file, path: media + '/' + prior.file };
    reused = true;
  }
  if (!reused) await requireSpace(absolute, (await fs.promises.stat(source)).size);
  // Publish a verified file in one step. A failed or interrupted transfer
  // must never expose a truncated MP4 under the final name.
  const transfer = path.join(absolute, '.shakthi-' + require('node:crypto').randomUUID() + '.tmp');
  if (!reused) {
    try {
      await fs.promises.copyFile(source, transfer, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      await verify(source, transfer);
    } catch (error) {
      if (error.code !== 'EEXIST') await fs.promises.rm(transfer, { force: true });
      throw error;
    }
  }
  // The preview is advisory. Claim the actual filename exclusively at save time.
  try {
    while (!reused) {
      validate();
      dest = destination(notePath, name, p => occupied.has(path.basename(p).normalize().toLowerCase()));
      output = path.join(absolute, dest.file);
      if (journal) remember(source, { notePath, name, file: dest.file });
      try {
        await fs.promises.link(transfer, output);
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        occupied.add(dest.file.normalize().toLowerCase());
      }
    }
  } finally {
    if (!reused) await fs.promises.rm(transfer, { force: true });
  }

  try {
    validate();
    const embed = /[\[\]#|^]/.test(dest.path)
      ? '![](' + dest.path.split('/').map(s => encodeURIComponent(s).replaceAll('(', '%28').replaceAll(')', '%29')).join('/') + ')'
      : '![[' + dest.path + ']]';
    if (reused && note && (await vault.read(note)).includes(embed)) return dest;
    if (!note) {
      await vault.create(notePath, '# ' + path.basename(notePath, '.md') + '\n\n' + embed + '\n');
    } else {
      const views = workspace.getLeavesOfType('markdown').map(l => l.view)
        .filter(v => v.file === note && v.getMode() === 'source');
      const view = position.type === 'cursor' ? views.find(v => v === position.view) : views[0];
      if (position.type === 'cursor' && (!view || view.editor.getValue() !== position.snapshot))
        throw Error('The editor changed. Select the note again or choose End of note.');
      if (view) {
        if (!reused || !view.editor.getValue().includes(embed)) {
          const edit = insertion(view.editor.getValue(), position, embed);
          view.editor.replaceRange(edit.block, view.editor.offsetToPos(edit.offset));
        }
        try { await view.save(); }
        catch (error) { error.keepMedia = true; throw error; }
      } else {
        await vault.process(note, text => {
          validate();
          return insertion(text, position, embed).content;
        });
      }
    }
    if (journal && (!current() || !(await vault.read(current())).includes(embed)))
      throw Error('Could not verify the embed. Your original recording was kept.');
  } catch (error) {
    // An editor may already contain the embed if flushing to disk failed.
    if (!journal && !error.keepMedia) await fs.promises.unlink(output).catch(() => {});
    throw error;
  }
  return dest;
}

module.exports = { captureDate, suggestedName, destination, insertion, saveCapture };
