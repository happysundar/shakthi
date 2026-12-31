const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src');

function packRecorder() {
  const pkg = process.env.SHAKTHI_RECORDER_PACKAGE || path.join(root, 'dist/recorder');
  if (!fs.existsSync(pkg) && process.platform === 'darwin') {
    execFileSync('bash', [path.join(root, 'native/recorder/package.sh'), pkg], { stdio: 'inherit' });
  }
  if (!fs.existsSync(pkg)) return { sha256: '', files: {} };
  const binary = fs.readFileSync(pkg);
  const sha256 = crypto.createHash('sha256').update(binary).digest('hex');
  const compress = buf => zlib.brotliCompressSync(buf).toString('base64');
  const files = { recorder: compress(binary) };
  const iconsDir = path.join(root, 'native/recorder/icons');
  for (const name of fs.readdirSync(iconsDir).sort()) {
    const file = path.join(iconsDir, name);
    if (fs.statSync(file).isFile()) files['icons/' + name] = compress(fs.readFileSync(file));
  }
  const themeDir = path.join(root, 'theme');
  for (const name of fs.readdirSync(themeDir).sort()) {
    if (/\.woff2$|-OFL\.txt$/.test(name)) {
      files['theme/' + name] = compress(fs.readFileSync(path.join(themeDir, name)));
    }
  }
  return { sha256, files };
}

const files = ['main.js', ...fs.readdirSync(path.join(src, 'lib'))
  .filter(file => file.endsWith('.js')).sort().map(file => 'lib/' + file)];
const registry = files.map(file => {
  const source = fs.readFileSync(path.join(src, file), 'utf8');
  return JSON.stringify(file) + ': function(module, exports, require) {\n' + source + '\n}';
});
registry.push('"lib/recorder-bundle.js": function(module) {\nmodule.exports = ' +
  JSON.stringify(packRecorder()) + ';\n}');
const output = `'use strict';
const modules = { ${registry.join(',\n')} };
const cache = Object.create(null);
const path = require('path').posix;
function load(id) {
  if (cache[id]) return cache[id].exports;
  const entry = { exports: {} };
  cache[id] = entry;
  try {
    modules[id](entry, entry.exports, name => {
      if (!name.startsWith('.')) return require(name);
      const base = path.normalize(path.join(path.dirname(id), name));
      const target = Object.hasOwn(modules, base) ? base : base + '.js';
      if (!Object.hasOwn(modules, target)) throw new Error('Unknown module: ' + name);
      return load(target);
    });
  } catch (error) {
    delete cache[id];
    throw error;
  }
  return entry.exports;
}
module.exports = load('main.js');
`;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/main.js'), output);
