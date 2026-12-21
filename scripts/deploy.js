const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { migrateFocusModes } = require('../src/lib/store');

const root = path.resolve(__dirname, '..');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

const serialize = data => JSON.stringify(data, null, 2) + '\n';

function replaceFile(file, data) {
  const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomUUID());
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function deploy(vault = process.env.OBSIDIAN_VAULT || path.join(os.homedir(), 'obsidian_vault')) {
  const config = path.join(vault, '.obsidian');
  if (!fs.statSync(config).isDirectory()) throw new Error('Obsidian configuration directory is missing');
  const plugins = path.join(config, 'plugins');
  const destination = path.join(plugins, 'shakthi');
  const communityPath = path.join(config, 'community-plugins.json');
  const lazyPath = path.join(plugins, 'lazy-plugins', 'data.json');
  const dataPath = path.join(destination, 'data.json');
  const community = readJson(communityPath, []);
  if (!Array.isArray(community)) throw new Error('Invalid community plugin list');

  const lazy = readJson(lazyPath, null);
  const updateLazy = lazy !== null || fs.existsSync(path.join(path.dirname(lazyPath), 'manifest.json'));
  let lazyConfig;
  if (updateLazy) {
    if (lazy !== null && (typeof lazy !== 'object' || Array.isArray(lazy))) {
      throw new Error('Invalid Lazy Loader configuration');
    }
    lazyConfig = lazy || {};
    lazyConfig.desktop ||= {};
    lazyConfig.desktop.plugins ||= {};
    lazyConfig.desktop.plugins.shakthi = { ...lazyConfig.desktop.plugins.shakthi, startupType: 'instant' };
    lazyConfig.desktop.plugins['focus-modes'] = {
      ...lazyConfig.desktop.plugins['focus-modes'], startupType: 'disabled',
    };
  }

  const artifacts = ['manifest.json', 'styles.css', 'dist/main.js'].map(file =>
    [path.basename(file), fs.readFileSync(path.join(root, file))]);
  // Inline the fonts and wallpaper so Sync needs only the two theme files.
  const themeRoot = path.join(root, 'theme');
  const themePath = path.join(config, 'themes', 'shakthi');
  const asset = (name, mime) => 'url("data:' + mime + ';base64,' +
    fs.readFileSync(path.join(themeRoot, name)).toString('base64') + '")';
  const wallpaper = 'body { --sh-doodles: ' + asset('doodles.png', 'image/png') + '; }';
  const css = fs.readFileSync(path.join(themeRoot, 'theme.css'), 'utf8')
    .replace(/url\(([A-Za-z-]+\.woff2)\)/g, (_, name) => asset(name, 'font/woff2'));
  fs.mkdirSync(themePath, { recursive: true });
  const licenses = fs.readdirSync(themeRoot).filter(name => name.endsWith('-OFL.txt'))
    .map(name => '/* ' + name + '\n' + fs.readFileSync(path.join(themeRoot, name), 'utf8') + ' */');
  replaceFile(path.join(themePath, 'theme.css'), [css, wallpaper, ...licenses].join('\n'));
  replaceFile(path.join(themePath, 'manifest.json'), fs.readFileSync(path.join(themeRoot, 'manifest.json')));
  const seed = fs.existsSync(dataPath) ? null
    : migrateFocusModes(readJson(path.join(plugins, 'focus-modes', 'data.json'), null));
  fs.mkdirSync(destination, { recursive: true });
  for (const [name, data] of artifacts) replaceFile(path.join(destination, name), data);
  if (seed) {
    try {
      fs.writeFileSync(dataPath, serialize(seed), { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  if (lazyConfig) replaceFile(lazyPath, serialize(lazyConfig));
  const enabled = [...new Set([...community.filter(id => id !== 'focus-modes'), 'shakthi'])];
  replaceFile(communityPath, serialize(enabled));
  return destination;
}

if (require.main === module) console.log('Installed and enabled Shakthi in ' + deploy());
module.exports = { deploy };
