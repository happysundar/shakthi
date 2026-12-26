const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { downloadLecture, youtubeId, parseYtDlpProgress, formatProgressText } = require('../src/lib/youtube-download');
const { pauseOnLoad, clearLectureAutoplayGuard } = require('../src/lib/youtube-playback');

const id = 'qGPH0rxoBwE';
const url = 'https://www.youtube.com/watch?v=' + id;

test('only extract a video ID, never forward arbitrary URLs or playlist parameters', () => {
  assert.equal(youtubeId(url + '&list=extra&t=30'), id);
  assert.equal(youtubeId('https://youtu.be/' + id), id);
  for (const bad of [url.replace('www.', 'not'), url + '%20x', 'https://www.youtube.com/playlist?list=abc', undefined]) {
    assert.equal(youtubeId(bad), null);
  }
});

test('publish complete MP4 once, clean failures and refuse a changed note', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shakthi-yt-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const getFullPath = name => path.join(root, name);
  const vault = {
    adapter: { getFullPath },
    createFolder: name => fs.mkdir(getFullPath(name)),
    getAbstractFileByPath(name) {
      const stat = require('node:fs').statSync(getFullPath(name), {throwIfNoEntry:false});
      return stat && { path:name, stat };
    },
  };
  const app = {vault, fileManager:{generateMarkdownLink:file => '[[' + file.path + ']]'}};
  let valid = true;
  const save = run => downloadLecture(app, {path:'Lecture.md'}, id, () => assert.ok(valid), () => {}, run);
  const write = args => {
    assert.equal(args.at(-1), url);
    assert.ok(args.includes('--no-playlist'));
    return fs.writeFile(args.at(-2), '0000ftypisom');
  };
  await assert.rejects(save(args => fs.writeFile(args.at(-2), '<html>')), /MP4/);
  await assert.rejects(save(async args => { await write(args); valid = false; }), /valid/);
  assert.deepEqual(await fs.readdir(root), []);
  valid = true;
  const link = await save(write);
  assert.equal(link, '![[media/YouTube-' + id + '.mp4]]');
  assert.equal(await save(assert.fail), link);
});

test('pause initial and delayed autoplay, allow keyboard play, reset for next lecture', () => {
  const events = {};
  const video = { matches: () => true, paused:false, pause() { this.paused = true; } };
  const context = {
    URL, AbortController, window:{}, location:{href:url},
    document:{
      querySelectorAll: () => [video],
      addEventListener(name, handler, {signal}) {
        events[name] = event => { if (!signal.aborted) handler(event); };
      },
    },
  };
  const load = () => require('node:vm').runInNewContext('(' + pauseOnLoad + ')()', context);
  load();
  assert.ok(video.paused);
  video.paused = false;
  events.play({target:video});
  assert.ok(video.paused);
  events.keydown({type:'keydown',key:'k',isTrusted:true,target:{}});
  video.paused = false;
  load();
  events.play({target:video});
  assert.equal(video.paused,false);
  context.location.href = url.replace(id, 'abcdefghijk');
  load();
  assert.ok(video.paused);
  events.keydown({ type: 'keydown', key: 'k', isTrusted: true, target: {} });
  require('node:vm').runInNewContext('(' + clearLectureAutoplayGuard + ')()', context);
  load();
  assert.ok(video.paused);
});

test('downloadLecture passes Netscape cookies when signed in, cleans up on failure, and stays signed out without markers', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shakthi-yt-auth-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const getFullPath = name => path.join(root, name);
  const vault = {
    adapter: { getFullPath },
    createFolder: name => fs.mkdir(getFullPath(name)),
    getAbstractFileByPath(name) {
      const stat = require('node:fs').statSync(getFullPath(name), { throwIfNoEntry: false });
      return stat && { path: name, stat };
    },
  };
  const app = { vault, fileManager: { generateMarkdownLink: file => '[[' + file.path + ']]' } };
  const nowSec = 1_800_000_000;

  let seenOpts;
  const emptySession = { fromPartition: () => ({ cookies: { get: async () => [] } }) };
  await downloadLecture(app, { path: 'A.md', basename: 'A' }, id, () => {}, () => {}, (args, _t, _f, opts) => {
    seenOpts = opts;
    return fs.writeFile(args.at(-2), '0000ftypisom');
  }, { platform: 'darwin', sessionApi: emptySession, nowSec });
  assert.deepEqual(seenOpts, {});

  const signedInSession = {
    fromPartition: () => ({
      cookies: {
        get: async ({ domain }) => domain === 'google.com'
          ? [{ domain: '.google.com', path: '/', secure: true, httpOnly: true, expirationDate: nowSec + 300, name: 'SAPISID', value: 'xyz' }]
          : [],
      },
    }),
  };
  let cookiePath;
  await assert.rejects(
    downloadLecture(app, { path: 'B.md', basename: 'B' }, 'abcdefghijk', () => {}, () => {}, async (_args, _t, _f, opts) => {
      cookiePath = opts.cookiesFile;
      assert.equal(opts.userAgent, 'Vivaldi-Test-UA');
      const content = await fs.readFile(cookiePath, 'utf8');
      assert.match(content, /#HttpOnly_\.google\.com\tTRUE\t\/\tTRUE\t\d+\tSAPISID\txyz/);
      throw Error('yt-dlp failed');
    }, { platform: 'darwin', sessionApi: signedInSession, userAgent: 'Vivaldi-Test-UA', nowSec }),
    /yt-dlp failed/,
  );
  await assert.rejects(fs.stat(cookiePath), { code: 'ENOENT' });
});

test('parses yt-dlp progress lines and streams download phases through tracker', async t => {
  assert.deepEqual(
    parseYtDlpProgress('SHAKTHI_PROG| 42.6%| 3.2MiB/s|00:18|downloading'),
    { phase: 'downloading', percent: 42.6, speed: '3.2MiB/s', eta: '00:18' },
  );
  assert.equal(
    formatProgressText({ phase: 'downloading', percent: 42.6, speed: '3.2MiB/s', eta: '00:18' }),
    'Downloading 43% · 3.2MiB/s · ETA 00:18',
  );
  assert.deepEqual(
    parseYtDlpProgress('SHAKTHI_PROG|100%|N/A|Unknown|finished'),
    { phase: 'finalizing', percent: 100, speed: '', eta: '' },
  );
  assert.deepEqual(
    parseYtDlpProgress('[Merger] Merging formats into "lecture.mp4"'),
    { phase: 'finalizing', percent: null, speed: '', eta: '' },
  );

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shakthi-yt-prog-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const getFullPath = name => path.join(root, name);
  const vault = {
    adapter: { getFullPath },
    createFolder: name => fs.mkdir(getFullPath(name)),
    getAbstractFileByPath(name) {
      const stat = require('node:fs').statSync(getFullPath(name), { throwIfNoEntry: false });
      return stat && { path: name, stat };
    },
  };
  const app = { vault, fileManager: { generateMarkdownLink: file => '[[' + file.path + ']]' } };
  const phases = [];
  const controller = new AbortController();
  const tracker = { signal: controller.signal, update: state => phases.push(state.phase) };
  await downloadLecture(app, { path: 'P.md', basename: 'P' }, id, () => {}, tracker, async (args, _t, _f, opts) => {
    assert.equal(opts.signal, controller.signal);
    opts.onProgress({ phase: 'downloading', percent: 50, speed: '2MiB/s', eta: '00:10' });
    return fs.writeFile(args.at(-2), '0000ftypisom');
  }, { platform: 'darwin', sessionApi: null });
  assert.deepEqual(phases, ['starting', 'downloading', 'verifying', 'saving']);
});
