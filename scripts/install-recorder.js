// Keep the platform-specific executable outside the synced vault.
if (process.platform === 'darwin') {
  const fs = require('node:fs');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const root = path.resolve(__dirname, '..');
  const source = path.join(root, 'native/recorder');
  const home = path.join(require('node:os').homedir(), 'Library/Application Support/Shakthi');
  fs.mkdirSync(home, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(home, 'build-'));
  try {
    const file = path.join(scratch, 'recorder');
    if (process.env.SHAKTHI_RECORDER_PACKAGE) fs.copyFileSync(process.env.SHAKTHI_RECORDER_PACKAGE, file);
    else execFileSync('bash', [path.join(source, 'package.sh'), file], { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--strict', '--all-architectures', file]);
    execFileSync('lipo', [file, '-verify_arch', 'arm64', 'x86_64']);
    if (execFileSync(file, ['version'], { encoding: 'utf8', timeout: 5000 }).trim() !== '2')
      throw Error('Incompatible recorder package');
    fs.cpSync(path.join(source, 'icons'), path.join(home, 'icons'), { recursive: true });
    fs.mkdirSync(path.join(home, 'theme'), { recursive: true });
    for (const name of fs.readdirSync(path.join(root, 'theme'))) {
      if (/\.woff2$|-OFL\.txt$/.test(name)) fs.copyFileSync(path.join(root, 'theme', name), path.join(home, 'theme', name));
    }
    fs.renameSync(file, path.join(home, 'recorder'));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
