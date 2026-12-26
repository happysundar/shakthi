const fs = require('node:fs');
const path = require('node:path');
const execute = require('node:util').promisify(require('node:child_process').execFile);

function readSession(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
    return data?.version === 1 ? data : {};
  } catch { return {}; }
}

function remember(file, data) {
  const temp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify({ ...readSession(file), ...data, version: 1 }),
      { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(temp, file + '.json');
  } finally { fs.rmSync(temp, { force: true }); }
}

async function recover(folder, helper, run = execute) {
  const names = (await fs.promises.readdir(folder, { withFileTypes: true }))
    .filter(e => e.isFile() && /^Capture-[\w.-]+\.mp4\.partial\.mp4$/.test(e.name));
  const result = { recovered: 0, failed: 0 };
  for (const entry of names) {
    const file = path.join(folder, entry.name.slice(0, -12));
    try {
      await run(helper, ['recover', file]);
      result.recovered++;
    } catch (error) {
      if (error.stderr?.includes('Recorder busy')) return { ...result, busy: true };
      result.failed++;
    }
  }
  return result;
}

async function requireSpace(folder, bytes, stats = fs.promises.statfs) {
  const { bavail, bsize } = await stats(folder);
  if (bavail * bsize < bytes + 256 * 1024 ** 2)
    throw Error('Free more space before saving. Your recording is still in captures.');
}

async function verify(source, output) {
  const files = [];
  try {
    for (const name of [source, output]) files.push(await fs.promises.open(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW));
    const [a,b] = await Promise.all(files.map(f => f.stat()));
    if (!a.size || !a.isFile() || !b.isFile() || a.size !== b.size) throw Error('Incomplete recording copy.');
    const buffers = files.map(() => Buffer.allocUnsafe(1024 ** 2));
    for (let offset = 0; offset < a.size; offset += buffers[0].length) {
      const size = Math.min(a.size - offset, buffers[0].length);
      const reads = await Promise.all(files.map((f,i) => f.read(buffers[i], 0, size, offset)));
      if (reads.some(r => r.bytesRead !== size) || !buffers[0].subarray(0,size).equals(buffers[1].subarray(0,size)))
        throw Error('Recording copy could not be verified.');
    }
  } finally { await Promise.all(files.map(f => f.close())); }
}

module.exports = { readSession, remember, recover, verify, requireSpace };
