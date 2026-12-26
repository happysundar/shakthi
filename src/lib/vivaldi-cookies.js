const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const CHROMIUM_EPOCH_OFFSET_SEC = 11644473600;
const VERSION_RE = /^\d+\.\d+\.\d+\.\d+$/;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

const YOUTUBE_ALLOWLIST = new Set([
  'SID', 'HSID', 'SSID', 'APISID', 'SAPISID', 'SIDCC',
  '__Secure-1PSID', '__Secure-3PSID',
  '__Secure-1PAPISID', '__Secure-3PAPISID',
  '__Secure-1PSIDTS', '__Secure-3PSIDTS',
  '__Secure-1PSIDCC', '__Secure-3PSIDCC',
  '__Host-1PLSID', '__Host-3PLSID', '__Host-GAPS',
  'LOGIN_INFO', 'SOCS', 'CONSENT',
]);

const YOUTUBE_MARKERS = new Set([
  'SAPISID', '__Secure-1PSID', '__Secure-3PSID', 'LOGIN_INFO',
]);

const REQUIRED_COLUMNS = [
  'host_key', 'name', 'encrypted_value', 'path',
  'expires_utc', 'is_secure', 'is_httponly', 'samesite',
];

function defaultVivaldiDir(homeDir = os.homedir()) {
  return path.join(homeDir, 'Library', 'Application Support', 'Vivaldi');
}

function defaultPlistPath() {
  return '/Applications/Vivaldi.app/Contents/Info.plist';
}

function getVivaldiUserAgent(deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') return null;
  const readFileSync = deps.readFileSync || ((p, enc) => fs.readFileSync(p, enc));
  const vivaldiDir = deps.vivaldiDir || defaultVivaldiDir(deps.homeDir);
  const plistPath = deps.plistPath || defaultPlistPath();
  let chromeVer;
  let vivaldiVer;
  try {
    chromeVer = String(readFileSync(path.join(vivaldiDir, 'Last Version'), 'utf8')).trim();
  } catch { return null; }
  try {
    const plist = String(readFileSync(plistPath, 'utf8'));
    const match = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
    vivaldiVer = match ? match[1].trim() : '';
  } catch { return null; }
  if (!VERSION_RE.test(chromeVer) || !VERSION_RE.test(vivaldiVer)) return null;
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36 Vivaldi/${vivaldiVer}`;
}

function stripLeadingDot(host) {
  return String(host || '').trim().replace(/^\./, '').toLowerCase();
}

function isValidHostname(value) {
  return HOSTNAME_RE.test(stripLeadingDot(value));
}

function hostMatches(hostKey, target) {
  const host = stripLeadingDot(hostKey);
  const domain = stripLeadingDot(target);
  if (!host || !domain) return false;
  return host === domain || host.endsWith('.' + domain);
}

function isYoutubeAllowlistCookie(hostKey, name) {
  return YOUTUBE_ALLOWLIST.has(name) &&
    (hostMatches(hostKey, 'youtube.com') || hostMatches(hostKey, 'google.com'));
}

function chromiumExpiresToUnixSec(expiresUtc, hasExpires) {
  if (hasExpires === 0 || hasExpires === false) return undefined;
  const n = Number(expiresUtc);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n / 1_000_000 - CHROMIUM_EPOCH_OFFSET_SEC;
}

function mapSameSite(code) {
  if (code === 0) return 'no_restriction';
  if (code === 1) return 'lax';
  if (code === 2) return 'strict';
  return 'unspecified';
}

function deriveV10Key(secret) {
  return crypto.pbkdf2Sync(Buffer.from(String(secret), 'utf8'), 'saltysalt', 1003, 16, 'sha1');
}

function decryptV10(encryptedBuf, key, { hostKey = '', dbVersion = 0 } = {}) {
  if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length <= 3) return null;
  const prefix = encryptedBuf.subarray(0, 3).toString('ascii');
  if (prefix !== 'v10') return null;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.from(' '.repeat(16), 'ascii'));
    const decrypted = Buffer.concat([decipher.update(encryptedBuf.subarray(3)), decipher.final()]);
    if (dbVersion >= 24) {
      if (decrypted.length < 32) return null;
      const expected = crypto.createHash('sha256').update(String(hostKey), 'utf8').digest();
      if (!decrypted.subarray(0, 32).equals(expected)) return null;
      return decrypted.subarray(32).toString('utf8');
    }
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

async function listVivaldiProfiles(deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') throw Error('Vivaldi cookie import is available on macOS.');
  const fsApi = deps.fs || fsp;
  const vivaldiDir = deps.vivaldiDir || defaultVivaldiDir(deps.homeDir);

  try {
    const stat = await fsApi.stat(vivaldiDir);
    if (!stat.isDirectory()) throw Error('Vivaldi profile directory was not found.');
  } catch {
    throw Error('Vivaldi profile directory was not found.');
  }

  const profiles = [];
  const exists = async p => {
    try { await fsApi.access(p, fs.constants.R_OK); return true; }
    catch { return false; }
  };

  let localStateParsed = false;
  try {
    const raw = await fsApi.readFile(path.join(vivaldiDir, 'Local State'), 'utf8');
    const json = JSON.parse(raw);
    const cache = json?.profile?.info_cache;
    if (cache && typeof cache === 'object') {
      localStateParsed = true;
      for (const [dir, entry] of Object.entries(cache)) {
        if (!dir || dir.includes('/') || dir.includes('..')) continue;
        const cookiesPath = path.join(vivaldiDir, dir, 'Cookies');
        if (await exists(cookiesPath)) {
          profiles.push({
            dir,
            name: (typeof entry?.name === 'string' && entry.name.trim()) ? entry.name.trim() : dir,
            cookiesPath,
          });
        }
      }
    }
  } catch {}

  if (!localStateParsed && !profiles.length) {
    const fallback = path.join(vivaldiDir, 'Default', 'Cookies');
    if (await exists(fallback)) {
      profiles.push({ dir: 'Default', name: 'Default', cookiesPath: fallback });
    }
  }

  if (!profiles.length) throw Error('No readable Vivaldi cookie database was found.');
  return profiles;
}

async function defaultRunSqlite(dbPath, sql) {
  try {
    const { stdout } = await execFileAsync('/usr/bin/sqlite3', ['-readonly', '-json', dbPath, sql], {
      timeout: 15000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    const trimmed = stdout.trim();
    return trimmed ? JSON.parse(trimmed) : [];
  } catch {
    throw Error('Could not read the Vivaldi cookie database.');
  }
}

async function defaultReadKeychain() {
  try {
    const { stdout } = await execFileAsync('/usr/bin/security', [
      'find-generic-password', '-w', '-s', 'Vivaldi Safe Storage', '-a', 'Vivaldi',
    ], { timeout: 30000, windowsHide: true });
    const secret = stdout.replace(/\r?\n$/, '');
    if (!secret) throw Error('empty');
    return secret;
  } catch {
    throw Error('Vivaldi Safe Storage was not available in the macOS Keychain.');
  }
}

async function withCopiedCookiesDb(cookiesPath, fn, deps = {}) {
  const fsApi = deps.fs || fsp;
  const tmpBase = deps.tmpDir || os.tmpdir();
  let stage;
  try {
    await fsApi.access(cookiesPath, fs.constants.R_OK);
  } catch {
    throw Error('Could not read the Vivaldi cookie database.');
  }
  try {
    stage = await fsApi.mkdtemp(path.join(tmpBase, 'shakthi-vivaldi-'));
    const dest = path.join(stage, 'Cookies');
    await fsApi.copyFile(cookiesPath, dest);
    for (const suffix of ['-wal', '-shm']) {
      try { await fsApi.copyFile(cookiesPath + suffix, dest + suffix); } catch {}
    }
    return await fn(dest);
  } finally {
    if (stage) await fsApi.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

async function listProfileDomains(cookiesPath, deps = {}) {
  const runSqlite = deps.runSqlite || defaultRunSqlite;
  return withCopiedCookiesDb(cookiesPath, async dbPath => {
    const cols = await runSqlite(dbPath, 'PRAGMA table_info(cookies);');
    const colNames = new Set((cols || []).map(c => c.name));
    if (!colNames.has('host_key')) throw Error('Could not read the Vivaldi cookie database.');
    const rows = await runSqlite(dbPath, 'SELECT DISTINCT host_key FROM cookies;');
    const set = new Set();
    for (const row of rows || []) {
      const host = stripLeadingDot(row?.host_key);
      if (host) set.add(host);
    }
    return [...set].sort();
  }, deps);
}

function selectAndDecryptRows(rows, { youtube = true, domains = [], key, dbVersion = 0, nowSec = Date.now() / 1000 }) {
  const extraDomains = domains.map(stripLeadingDot).filter(Boolean);
  const cookies = [];
  let skipped = 0;

  for (const row of rows || []) {
    const hostKey = row?.host_key;
    const name = row?.name;
    if (!hostKey || !name) continue;

    const matchExtra = extraDomains.some(d => hostMatches(hostKey, d));
    const matchYoutube = youtube && isYoutubeAllowlistCookie(hostKey, name);
    if (!matchExtra && !matchYoutube) continue;

    if (typeof row.top_frame_site_key === 'string' && row.top_frame_site_key.length > 0) {
      skipped++;
      continue;
    }

    const expirationDate = chromiumExpiresToUnixSec(row.expires_utc, row.has_expires);
    if (Number.isFinite(expirationDate) && expirationDate <= nowSec) {
      skipped++;
      continue;
    }

    let value = typeof row.value === 'string' && row.value.length > 0 ? row.value : null;
    if (value === null) {
      const hex = typeof row.encrypted_value_hex === 'string' ? row.encrypted_value_hex : '';
      if (!hex) {
        skipped++;
        continue;
      }
      const buf = Buffer.from(hex, 'hex');
      value = decryptV10(buf, key, { hostKey, dbVersion });
      if (value === null || value.length === 0) {
        skipped++;
        continue;
      }
    }

    cookies.push({
      name,
      value,
      domain: hostKey,
      path: row.path || '/',
      secure: Boolean(row.is_secure),
      httpOnly: Boolean(row.is_httponly),
      sameSite: mapSameSite(Number(row.samesite)),
      ...(Number.isFinite(expirationDate) ? { expirationDate } : {}),
      youtubeAllowlist: isYoutubeAllowlistCookie(hostKey, name),
    });
  }

  return { cookies, skipped };
}

async function readVivaldiCookies(cookiesPath, { youtube = true, domains = [] } = {}, deps = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') throw Error('Vivaldi cookie import is available on macOS.');
  if (!youtube && (!Array.isArray(domains) || !domains.length)) {
    return { cookies: [], skipped: 0 };
  }
  const runSqlite = deps.runSqlite || defaultRunSqlite;
  const readKeychain = deps.readKeychain || defaultReadKeychain;
  const nowSec = deps.nowSec ?? (Date.now() / 1000);

  const secret = await readKeychain();
  const key = deriveV10Key(secret);

  return withCopiedCookiesDb(cookiesPath, async dbPath => {
    const cols = await runSqlite(dbPath, 'PRAGMA table_info(cookies);');
    const colNames = new Set((cols || []).map(c => c.name));
    for (const required of REQUIRED_COLUMNS) {
      if (!colNames.has(required)) {
        throw Error('Could not read the Vivaldi cookie database.');
      }
    }
    let dbVersion = 0;
    try {
      const meta = await runSqlite(dbPath, "SELECT value FROM meta WHERE key = 'version';");
      const parsed = Number(meta?.[0]?.value);
      if (Number.isFinite(parsed)) dbVersion = parsed;
    } catch {}

    const selectCols = [
      'host_key', 'name', 'path', 'expires_utc', 'is_secure', 'is_httponly', 'samesite',
      'hex(encrypted_value) AS encrypted_value_hex',
      colNames.has('value') ? 'value' : "'' AS value",
      colNames.has('has_expires') ? 'has_expires' : '1 AS has_expires',
      colNames.has('top_frame_site_key') ? 'top_frame_site_key' : "'' AS top_frame_site_key",
    ];
    const rows = await runSqlite(dbPath, `SELECT ${selectCols.join(', ')} FROM cookies;`);
    return selectAndDecryptRows(rows, { youtube, domains, key, dbVersion, nowSec });
  }, deps);
}

module.exports = {
  CHROMIUM_EPOCH_OFFSET_SEC,
  YOUTUBE_ALLOWLIST,
  YOUTUBE_MARKERS,
  getVivaldiUserAgent,
  stripLeadingDot,
  isValidHostname,
  hostMatches,
  isYoutubeAllowlistCookie,
  chromiumExpiresToUnixSec,
  mapSameSite,
  deriveV10Key,
  decryptV10,
  listVivaldiProfiles,
  listProfileDomains,
  selectAndDecryptRows,
  readVivaldiCookies,
};
