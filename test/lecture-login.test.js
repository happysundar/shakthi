const test = require('node:test');
const assert = require('node:assert/strict');
const { handleLectureLogin, lectureRoute, checkLecture } = require('../src/lib/lecture-login');
const vm = require('node:vm');
const lecture = 'https://www.coursera.org/learn/ml/lecture/one/start';
const landing = 'https://www.coursera.org/learn/ml';
const watch = 'https://www.youtube.com/watch?v=a&list=abc';
function reader(url) {
  return { currentUrl() { return this.url; }, url,
    navigate(target) { this.url = target; },
    wv: { executeJavaScript() { return this.state; } } };
}

test('a masked missing lecture opens course login once and returns after visible account confirmation', async () => {
  const view = reader(lecture);
  view.wv.state = 'missing';
  assert.ok(await handleLectureLogin(view, view.url));
  assert.equal(view.url, landing);
  view.wv.state = 'signed-out';
  await handleLectureLogin(view, view.url);
  assert.equal(view.lectureLogin.target, lecture);
  view.url = landing;
  view.wv.state = 'account';
  assert.ok(await handleLectureLogin(view, view.url));
  assert.equal(view.url, lecture);
  assert.equal(view.pendingInitialRestore, true);
  view.wv.state = 'missing';
  assert.equal(await handleLectureLogin(view, view.url), false);
  assert.equal(view.url, lecture);
});

test('an available course player is left alone and older inspections cannot redirect a new page', async () => {
  const view = reader(lecture);
  view.wv.state = 'player';
  assert.equal(await handleLectureLogin(view, lecture), false);
  assert.equal(view.url, lecture);
  const changed = reader(lecture);
  changed.wv.executeJavaScript = () => { changed.url = landing; return 'missing'; };
  await handleLectureLogin(changed, lecture);
  assert.equal(changed.url, landing);
  assert.ok(!changed.lectureLogin);
});

test('YouTube stays outside the lecture login flow', async () => {
  const view = reader(watch);
  view.wv.executeJavaScript = () => assert.fail('Unexpected sign-in attempt');
  assert.equal(lectureRoute(watch), null);
  assert.equal(await handleLectureLogin(view, watch), false);
  assert.equal(await handleLectureLogin(view, watch, true), false);
});

test('Coursera uses the course page login control after load, not an early fragment navigation', () => {
  let clicks = 0;
  const context = { URL, location: new URL(landing), document: {
    readyState: 'loading', body: { innerText: '' }, querySelector: selector => selector.startsWith('a[href*="authMode') ?
      { href: landing + '#authMode=login', click: () => clicks++ } : null,
  } };
  const run = () => vm.runInNewContext('(' + checkLecture + ')(' +
    JSON.stringify({ expected: landing, provider: 'coursera', signIn: true }) + ')', context);
  assert.equal(run(), 'signed-out');
  context.document.readyState = 'complete';
  assert.equal(run(), 'opening');
  assert.equal(clicks, 1);
});
