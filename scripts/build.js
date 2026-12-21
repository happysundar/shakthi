const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src');
const files = ['main.js', ...fs.readdirSync(path.join(src, 'lib'))
  .filter(file => file.endsWith('.js')).sort().map(file => 'lib/' + file)];
const registry = files.map(file => {
  const source = fs.readFileSync(path.join(src, file), 'utf8');
  return JSON.stringify(file) + ': function(module, exports, require) {\n' + source + '\n}';
});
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
