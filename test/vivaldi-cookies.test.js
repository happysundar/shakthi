const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const {
  CHROMIUM_EPOCH_OFFSET_SEC,
  getVivaldiUserAgent,
  chromiumExpiresToUnixSec,
  deriveV10Key,
  decryptV10,
  selectAndDecryptRows,
  readVivaldiCookies,
  listVivaldiProfiles,
} = require('../src/lib/vivaldi-cookies');

const {
  SHAKTHI_PARTITION,
  toElectronCookie,
  formatNetscapeCookies,
  withYoutubeCookies,
  importVivaldiCookies,
  shouldShowYoutubeSignedOutRow,
} = require('../src/lib/vivaldi-import');

function encryptV10(plaintext, secret, { hostKey = '', dbVersion = 0 } = {}) {
  const key = deriveV10Key(secret);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, Buffer.from(' '.repeat(16), 'ascii'));
  const payload = dbVersion >= 24
    ? Buffer.concat([crypto.createHash('sha256').update(hostKey, 'utf8').digest(), Buffer.from(plaintext, 'utf8')])
    : Buffer.from(plaintext, 'utf8');
  return Buffer.concat([Buffer.from('v10', 'ascii'), cipher.update(payload), cipher.final()]);
}

test('decrypts v10 blobs for both legacy and v24 databases and skips v20 prefixes', () => {
  const secret = 'test-safe-storage-secret';
  const key = deriveV10Key(secret);
  const legacyBlob = encryptV10('cookie-secret-1', secret);
  assert.equal(decryptV10(legacyBlob, key), 'cookie-secret-1');

  const v24Blob = encryptV10('cookie-secret-2', secret, { hostKey: '.google.com', dbVersion: 24 });
  assert.equal(decryptV10(v24Blob, key, { hostKey: '.google.com', dbVersion: 24 }), 'cookie-secret-2');
  assert.equal(decryptV10(v24Blob, key, { hostKey: '.youtube.com', dbVersion: 24 }), null);

  const v20Blob = Buffer.concat([Buffer.from('v20', 'ascii'), legacyBlob.subarray(3)]);
  assert.equal(decryptV10(v20Blob, key), null);
});

test('converts Chromium timestamps, handles session cookies, and skips expired rows', () => {
  const nowSec = 1_800_000_000;
  const futureSec = nowSec + 3600;
  const futureUtc = (futureSec + CHROMIUM_EPOCH_OFFSET_SEC) * 1_000_000;
  const pastUtc = (nowSec - 60 + CHROMIUM_EPOCH_OFFSET_SEC) * 1_000_000;

  assert.equal(chromiumExpiresToUnixSec(0, 1), undefined);
  assert.equal(chromiumExpiresToUnixSec(futureUtc, 0), undefined);
  assert.equal(chromiumExpiresToUnixSec(futureUtc, 1), futureSec);

  const secret = 's';
  const key = deriveV10Key(secret);
  const rows = [
    { host_key: '.google.com', name: 'SID', encrypted_value_hex: encryptV10('live', secret).toString('hex'), path: '/', expires_utc: futureUtc, has_expires: 1, is_secure: 1, is_httponly: 1, samesite: 1 },
    { host_key: '.google.com', name: 'HSID', encrypted_value_hex: encryptV10('sess', secret).toString('hex'), path: '/', expires_utc: 0, has_expires: 0, is_secure: 1, is_httponly: 1, samesite: 0 },
    { host_key: '.google.com', name: 'SSID', encrypted_value_hex: encryptV10('old', secret).toString('hex'), path: '/', expires_utc: pastUtc, has_expires: 1, is_secure: 1, is_httponly: 1, samesite: 1 },
  ];
  const { cookies, skipped } = selectAndDecryptRows(rows, { youtube: true, domains: [], key, nowSec });
  assert.equal(skipped, 1);
  assert.equal(cookies.length, 2);
  assert.equal(cookies[0].name, 'SID');
  assert.equal(cookies[0].expirationDate, futureSec);
  assert.equal(cookies[1].name, 'HSID');
  assert.equal('expirationDate' in cookies[1], false);
});

test('selection applies YouTube allowlist, extra domain boundaries, and skips partitioned cookies', () => {
  const secret = 's';
  const key = deriveV10Key(secret);
  const nowSec = 1_800_000_000;
  const futureUtc = (nowSec + 3600 + CHROMIUM_EPOCH_OFFSET_SEC) * 1_000_000;
  const enc = v => encryptV10(v, secret).toString('hex');

  const rows = [
    { host_key: '.google.com', name: 'SAPISID', encrypted_value_hex: enc('a'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 0, samesite: 1 },
    { host_key: '.google.com', name: 'NID', encrypted_value_hex: enc('b'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 1, samesite: 1 },
    { host_key: '.notgoogle.com', name: 'SAPISID', encrypted_value_hex: enc('c'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 0, samesite: 1 },
    { host_key: 'www.example.com', name: 'tok', encrypted_value_hex: enc('d'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 1, samesite: 2 },
    { host_key: 'notexample.com', name: 'tok', encrypted_value_hex: enc('e'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 1, samesite: 2 },
    { host_key: '.youtube.com', name: 'LOGIN_INFO', encrypted_value_hex: enc('f'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 1, samesite: 1, top_frame_site_key: 'https://embed.example' },
    { host_key: '.youtube.com', name: 'SID', encrypted_value_hex: Buffer.concat([Buffer.from('v20'), Buffer.alloc(16)]).toString('hex'), path: '/', expires_utc: futureUtc, is_secure: 1, is_httponly: 1, samesite: 1 },
  ];

  const { cookies, skipped } = selectAndDecryptRows(rows, { youtube: true, domains: ['example.com'], key, nowSec });
  assert.deepEqual(cookies.map(c => `${c.domain}:${c.name}`), ['.google.com:SAPISID', 'www.example.com:tok']);
  assert.equal(skipped, 2);
});

test('__Host- cookies omit domain, force path /, and require secure', () => {
  const spec = toElectronCookie({
    name: '__Host-1PLSID',
    value: 'val',
    domain: 'accounts.google.com',
    path: '/sub',
    secure: false,
    httpOnly: true,
    sameSite: 'lax',
  });
  assert.equal('domain' in spec, false);
  assert.equal(spec.path, '/');
  assert.equal(spec.secure, true);
  assert.equal(spec.url, 'https://accounts.google.com/');
});

test('builds Vivaldi user agent from Last Version and Info.plist and returns null when missing or malformed', () => {
  const files = {
    '/vivaldi/Last Version': '156.0.8078.161\n',
    '/app/Info.plist': '<plist><dict><key>CFBundleShortVersionString</key><string>8.3.4191.64</string></dict></plist>',
  };
  const readFileSync = p => {
    if (!Object.hasOwn(files, p)) throw Error('ENOENT');
    return files[p];
  };
  assert.equal(
    getVivaldiUserAgent({ platform: 'darwin', vivaldiDir: '/vivaldi', plistPath: '/app/Info.plist', readFileSync }),
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.161 Safari/537.36 Vivaldi/8.3.4191.64',
  );
  assert.equal(getVivaldiUserAgent({ platform: 'linux', vivaldiDir: '/vivaldi', plistPath: '/app/Info.plist', readFileSync }), null);
  files['/vivaldi/Last Version'] = 'bad-version';
  assert.equal(getVivaldiUserAgent({ platform: 'darwin', vivaldiDir: '/vivaldi', plistPath: '/app/Info.plist', readFileSync }), null);
  delete files['/app/Info.plist'];
  assert.equal(getVivaldiUserAgent({ platform: 'darwin', vivaldiDir: '/vivaldi', plistPath: '/app/Info.plist', readFileSync }), null);
});

test('importer writes only persist:shakthi-learning, reloads YouTube webviews, and never touches store', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shakthi-viv-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cookiesPath = path.join(root, 'Cookies');
  await fs.writeFile(cookiesPath, 'fake-sqlite');

  const secret = 'k-secret';
  const nowSec = 1_800_000_000;
  const futureUtc = (nowSec + 3600 + CHROMIUM_EPOCH_OFFSET_SEC) * 1_000_000;
  const partitionsUsed = [];
  const written = [];
  const sessionApi = {
    fromPartition(name) {
      partitionsUsed.push(name);
      return { cookies: { set: async spec => { written.push(spec); } } };
    },
  };
  let reloaded = 0;
  let nonYtReloaded = 0;
  const views = [
    { currentUrl: () => 'https://www.youtube.com/watch?v=abcdefghijk', wv: { reload() { reloaded++; } } },
    { currentUrl: () => 'https://learning.oreilly.com/book', wv: { reload() { nonYtReloaded++; } } },
  ];
  const runSqlite = async (_db, sql) => {
    if (sql.startsWith('PRAGMA')) {
      return ['host_key', 'name', 'encrypted_value', 'path', 'expires_utc', 'is_secure', 'is_httponly', 'samesite', 'value', 'has_expires', 'top_frame_site_key'].map(name => ({ name }));
    }
    if (sql.includes('FROM meta')) return [{ value: '24' }];
    return [
      {
        host_key: '.google.com',
        name: '__Secure-1PSID',
        path: '/',
        expires_utc: futureUtc,
        has_expires: 1,
        is_secure: 1,
        is_httponly: 1,
        samesite: 1,
        encrypted_value_hex: encryptV10('tok1', secret, { hostKey: '.google.com', dbVersion: 24 }).toString('hex'),
        value: '',
        top_frame_site_key: '',
      },
    ];
  };

  const result = await importVivaldiCookies(
    { cookiesPath, youtube: true, domains: [] },
    { platform: 'darwin', sessionApi, runSqlite, readKeychain: async () => secret, nowSec, views },
  );

  assert.equal(result.set, 1);
  assert.equal(result.skipped, 0);
  assert.deepEqual(partitionsUsed, [SHAKTHI_PARTITION]);
  assert.equal(written.length, 1);
  assert.equal(written[0].name, '__Secure-1PSID');
  assert.equal(written[0].value, 'tok1');
  assert.equal(reloaded, 1);
  assert.equal(nonYtReloaded, 0);
});

test('Netscape writer emits allowlist only with #HttpOnly_ and cleans up temp file on failure', async t => {
  const nowSec = 1_800_000_000;
  const text = formatNetscapeCookies([
    { domain: '.google.com', path: '/', secure: true, httpOnly: true, expirationDate: nowSec + 500, name: '__Secure-1PSID', value: 'v1' },
    { domain: '.google.com', path: '/', secure: true, httpOnly: false, expirationDate: nowSec + 500, name: 'NID', value: 'drop' },
    { domain: 'www.example.com', path: '/', secure: true, httpOnly: false, expirationDate: nowSec + 500, name: 'SID', value: 'drop' },
  ], nowSec);
  assert.match(text, /^# Netscape HTTP Cookie File\n/);
  assert.match(text, /#HttpOnly_\.google\.com\tTRUE\t\/\tTRUE\t\d+\t__Secure-1PSID\tv1/);
  assert.doesNotMatch(text, /NID/);
  assert.doesNotMatch(text, /example\.com/);

  const sessionApi = {
    fromPartition: () => ({
      cookies: {
        get: async ({ domain }) => domain === 'google.com'
          ? [{ domain: '.google.com', path: '/', secure: true, httpOnly: true, expirationDate: nowSec + 500, name: 'SAPISID', value: 'abc' }]
          : [],
      },
    }),
  };

  let capturedPath;
  await assert.rejects(
    withYoutubeCookies(async ({ cookiesFile, userAgent }) => {
      capturedPath = cookiesFile;
      assert.ok(cookiesFile);
      assert.equal(userAgent, 'Vivaldi-UA');
      const stat = await fs.stat(cookiesFile);
      assert.equal(stat.mode & 0o777, 0o600);
      throw Error('boom');
    }, { platform: 'darwin', sessionApi, userAgent: 'Vivaldi-UA', nowSec }),
    /boom/,
  );
  await assert.rejects(fs.stat(capturedPath), { code: 'ENOENT' });
});

test('logged-out helper reflects marker cookies, ignores youtube-nocookie, and honors dismissal', async () => {
  const nowSec = 1_800_000_000;
  const emptySession = { fromPartition: () => ({ cookies: { get: async () => [] } }) };
  const signedInSession = {
    fromPartition: () => ({
      cookies: {
        get: async ({ domain }) => domain === 'google.com'
          ? [{ domain: '.google.com', name: 'LOGIN_INFO', value: 'ok', expirationDate: nowSec + 60 }]
          : [],
      },
    }),
  };

  assert.equal(await shouldShowYoutubeSignedOutRow('https://www.youtube.com/watch?v=abcdefghijk', { sessionApi: emptySession, nowSec }), true);
  assert.equal(await shouldShowYoutubeSignedOutRow('https://www.youtube-nocookie.com/embed/abcdefghijk', { sessionApi: emptySession, nowSec }), false);
  assert.equal(await shouldShowYoutubeSignedOutRow('https://www.youtube.com/watch?v=abcdefghijk', { dismissed: true, sessionApi: emptySession, nowSec }), false);
  assert.equal(await shouldShowYoutubeSignedOutRow('https://www.youtube.com/watch?v=abcdefghijk', { sessionApi: signedInSession, nowSec }), false);
});

test('listVivaldiProfiles reads Local State and falls back to Default', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shakthi-viv-prof-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'Default'));
  await fs.writeFile(path.join(root, 'Default', 'Cookies'), 'db');

  const fallback = await listVivaldiProfiles({ platform: 'darwin', vivaldiDir: root });
  assert.deepEqual(fallback.map(p => p.name), ['Default']);

  await fs.writeFile(path.join(root, 'Local State'), JSON.stringify({
    profile: { info_cache: { Default: { name: 'Work' } } },
  }));
  const named = await listVivaldiProfiles({ platform: 'darwin', vivaldiDir: root });
  assert.deepEqual(named.map(p => p.name), ['Work']);
});
