const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { lectureKey } = require('./lecture-progress');
const { withYoutubeCookies } = require('./vivaldi-import');

const PROGRESS_PREFIX = 'SHAKTHI_PROG|';
const PROGRESS_TEMPLATE = `download:${PROGRESS_PREFIX}%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress.status)s`;

function cleanMetric(raw) {
  const value = String(raw || '').trim();
  if (!value || /^(n\/?a|unknown|none)$/i.test(value)) return '';
  return value;
}

function parseYtDlpProgress(line) {
  const text = String(line || '').trim();
  if (!text) return null;
  if (text.startsWith(PROGRESS_PREFIX)) {
    const [, pctRaw, speedRaw, etaRaw, statusRaw] = text.split('|');
    const status = String(statusRaw || '').trim().toLowerCase();
    const pctMatch = String(pctRaw || '').match(/(\d+(?:\.\d+)?)\s*%/);
    const percent = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : null;
    const speed = cleanMetric(speedRaw);
    const eta = cleanMetric(etaRaw);
    if (status === 'finished') {
      return { phase: 'finalizing', percent: 100, speed: '', eta: '' };
    }
    return { phase: 'downloading', percent, speed, eta };
  }
  if (/^\[(Merger|Fixup|ExtractAudio)\]/i.test(text) || /Merging formats into/i.test(text)) {
    return { phase: 'finalizing', percent: null, speed: '', eta: '' };
  }
  return null;
}

function formatProgressText(state) {
  if (!state) return 'Downloading YouTube video…';
  if (state.label) return state.label;
  if (state.phase === 'downloading') {
    const parts = [];
    parts.push(Number.isFinite(state.percent) ? `Downloading ${Math.round(state.percent)}%` : 'Downloading…');
    if (state.speed) parts.push(state.speed);
    if (state.eta) parts.push(`ETA ${state.eta}`);
    return parts.join(' · ');
  }
  if (state.phase === 'finalizing') return 'Finalizing MP4…';
  if (state.phase === 'verifying') return 'Verifying MP4…';
  if (state.phase === 'saving') return 'Saving to vault…';
  return 'Connecting to YouTube…';
}

function buildYtDlpArgs(args, options = {}) {
  const prefix = ['--ignore-config'];
  if (options?.cookiesFile) prefix.push('--cookies', options.cookiesFile);
  if (options?.userAgent) prefix.push('--user-agent', options.userAgent);
  return [...prefix, ...args];
}

function ytDlpEnv() {
  // Finder-launched Obsidian may lack Homebrew's Deno and ffmpeg on PATH.
  return {
    ...process.env,
    PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter),
  };
}

function runYtDlpStreaming(fullArgs, timeout, failure, options) {
  return new Promise((resolve, reject) => {
    const { onProgress, signal } = options;
    if (signal?.aborted) {
      reject(Error('YouTube download cancelled.'));
      return;
    }
    const child = spawn('yt-dlp', fullArgs, { env: ytDlpEnv(), windowsHide: true });
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let settled = false;
    let timedOut = false;
    let cancelled = false;

    const finish = (err, out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      if (err) reject(err);
      else resolve(out);
    };

    const onAbort = () => {
      cancelled = true;
      try { child.kill('SIGTERM'); } catch {}
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });

    const timer = timeout > 0 ? setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch {}
    }, timeout) : null;

    const handleChunk = chunk => {
      lineBuf += chunk.toString('utf8');
      const parts = lineBuf.split(/\r?\n|\r/);
      lineBuf = parts.pop() || '';
      for (const line of parts) {
        const parsed = parseYtDlpProgress(line);
        if (parsed && onProgress) {
          try { onProgress(parsed); } catch {}
        }
      }
    };

    child.stdout?.on('data', chunk => {
      if (stdout.length < 32 * 1024 * 1024) stdout += chunk.toString('utf8');
      handleChunk(chunk);
    });
    child.stderr?.on('data', chunk => {
      stderr = (stderr + chunk.toString('utf8')).slice(-65536);
      handleChunk(chunk);
    });
    child.on('error', error => {
      if (error.code === 'ENOENT') {
        finish(Error('Install yt-dlp to use YouTube downloads and playlist imports.'));
      } else {
        finish(Error(failure));
      }
    });
    child.on('close', code => {
      if (lineBuf) {
        const parsed = parseYtDlpProgress(lineBuf);
        if (parsed && onProgress) {
          try { onProgress(parsed); } catch {}
        }
      }
      if (cancelled) return finish(Error('YouTube download cancelled.'));
      if (code === 0) return finish(null, stdout);
      if (/sign in to confirm|sign in to prove/i.test(stderr)) {
        return finish(Error('YouTube asked for sign-in. Run Import Vivaldi cookies, then retry.'));
      }
      finish(Error(timedOut ? 'YouTube request timed out. Try again.' : failure));
    });
  });
}

async function runYtDlp(args, timeout, failure, options = {}) {
  const fullArgs = buildYtDlpArgs(args, options);
  if (options?.onProgress || options?.signal) {
    return runYtDlpStreaming(fullArgs, timeout, failure, options);
  }
  try {
    const { stdout } = await promisify(execFile)('yt-dlp', fullArgs,
      { env: ytDlpEnv(), timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    return stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('Install yt-dlp to use YouTube downloads and playlist imports.');
    if (/sign in to confirm|sign in to prove/i.test(error.stderr || '')) {
      throw Error('YouTube asked for sign-in. Run Import Vivaldi cookies, then retry.');
    }
    throw Error(error.killed ? 'YouTube request timed out. Try again.' : failure);
  }
}

function youtubeId(url) {
  if (!/^https?:\/\//i.test(url)) return null;
  return /^youtube:([A-Za-z0-9_-]{11})$/.exec(lectureKey(url))?.[1] || null;
}

const pending = new Set();

async function downloadLecture(app, note, id, check, notify, run = runYtDlp, cookieDeps = {}) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw Error('Invalid YouTube video ID.');
  const { vault, fileManager } = app;
  const folder = note.path.slice(0, note.path.lastIndexOf('/') + 1) + 'media';
  const relative = folder + '/YouTube-' + id + '.mp4';
  const destination = vault.adapter.getFullPath(relative);
  const link = file => '!' + fileManager.generateMarkdownLink(file, note.path).replace(/^!/, '');
  check();
  if (pending.has(destination)) throw Error('This lecture is already downloading.');
  const existing = vault.getAbstractFileByPath(relative);
  if (existing?.stat?.size) return link(existing);
  pending.add(destination);

  const tracker = notify && typeof notify === 'object' && typeof notify.update === 'function' ? notify : null;
  const report = state => {
    if (tracker) tracker.update(state);
  };

  let stage;
  try {
    if (tracker) {
      report({ phase: 'starting', percent: null, label: 'Connecting to YouTube…' });
    } else if (typeof notify === 'function') {
      notify('Downloading YouTube video for ' + note.basename + '…');
    }
    // Hidden staging keeps partial files out of the index. Publish without overwriting anything.
    stage = await fs.mkdtemp(vault.adapter.getFullPath('.shakthi-download-'));
    const output = path.join(stage, 'lecture.mp4');
    await withYoutubeCookies(opts => {
      const runOpts = tracker
        ? { ...opts, onProgress: report, signal: tracker.signal }
        : opts;
      return run([
        '--no-playlist', '--newline', '--progress', '--progress-template', PROGRESS_TEMPLATE,
        '--no-simulate', '--retries', '2', '--socket-timeout', '20',
        '-f', 'best[ext=mp4][vcodec!=none][acodec!=none]', '-o', output.replaceAll('%', '%%'),
        'https://www.youtube.com/watch?v=' + id,
      ], 3600000,
      'Could not download an MP4 with audio. Check the connection, video availability and yt-dlp version.',
      runOpts);
    }, cookieDeps);
    report({ phase: 'verifying', percent: null, label: 'Verifying MP4…' });
    const handle = await fs.open(output, 'r');
    try {
      const header = Buffer.alloc(12);
      await handle.read(header, 0, header.length, 0);
      if (header.toString('ascii', 4, 8) !== 'ftyp') throw Error('The download was not an MP4.');
    } finally { await handle.close(); }
    check();
    report({ phase: 'saving', percent: null, label: 'Saving to vault…' });
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
    check();
    await fs.link(output, destination);
    // The desktop adapter indexes filesystem events asynchronously.
    for (let i = 0; i < 100; i++) {
      const file = vault.getAbstractFileByPath(relative);
      if (file) return link(file);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('Saved ' + relative + '. Retry once Obsidian has indexed it.');
  } finally {
    pending.delete(destination);
    if (stage) await fs.rm(stage, { recursive: true, force: true });
  }
}

module.exports = {
  downloadLecture,
  runYtDlp,
  youtubeId,
  parseYtDlpProgress,
  formatProgressText,
};
