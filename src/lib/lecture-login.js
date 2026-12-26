// Keep a pending lecture in the reader only. Provider login pages never become bookmarks.
function lectureRoute(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const match = url.pathname.match(/^\/learn\/([\w-]+)\/lecture\/[\w-]+(?:\/|$)/);
  if (url.origin === 'https://www.coursera.org' && match) {
    return { landing: url.origin + '/learn/' + match[1] };
  }
  return null;
}

// Runs in the guest. Inspect visible navigation and player state only.
function checkLecture({ expected, signIn }) {
  if (location.href !== expected) return 'moved';
  if (location.pathname.includes('/lecture/') && document.querySelector('video')) return 'player';
  if (/we were not able to find the page|page not found/i.test(document.body?.innerText?.slice(0, 320))) return 'missing';
  if (document.querySelector('[role="dialog"] input[type="password"],[role="dialog"] input[type="email"]')) return 'form';
  const login = document.querySelector('a[href*="authMode=login"]');
  if (login) {
    if (signIn && document.readyState === 'complete' && new URL(login.href).origin === location.origin) {
      login.click();
      return 'opening';
    }
    return 'signed-out';
  }
  if (document.querySelector('a[href*="/logout"],[data-testid="user-dropdown"],[data-testid="user-menu-button"],a[href="/my-learning"]'))
    return 'account';
  return 'wait';
}

async function handleLectureLogin(view, url, explicit = false) {
  const pending = view.lectureLogin;
  const target = pending?.target || url;
  const route = lectureRoute(target);
  if (!route || !view.wv || !url || new URL(url).origin !== new URL(target).origin) return false;
  if (pending && lectureRoute(url) && require('./lecture-progress').lectureKey(url) !==
      require('./lecture-progress').lectureKey(target)) {
    view.lectureLogin = null;
    return false;
  }
  if (!pending && !explicit && view.lectureChecked === target) return false;
  const openForm = pending && url === route.landing && !pending.opened;
  const args = { expected: url, signIn: Boolean(explicit || openForm) };
  const state = await view.wv.executeJavaScript('(' + checkLecture + ')(' + JSON.stringify(args) + ')');
  if (pending && state === 'opening') pending.opened = true;
  if (view.closed || view.currentUrl() !== url || view.lectureLogin !== pending || state === 'moved') return true;
  if (pending) {
    if (lectureRoute(url) && (state === 'account' || state === 'player')) {
      view.lectureLogin = null;
      return false;
    }
    if (state === 'account' && url !== target && !/[?#&]authMode=/i.test(url)) {
      view.lectureLogin = null;
      view.pendingInitialRestore = true;
      view.loginSubmitted = false;
      view.pendingTargetUrl = null;
      view.navigate(target);
      return true;
    }
    return state === 'opening';
  }
  if (state === 'player') {
    view.lectureChecked = target;
    return explicit;
  }
  if (state === 'missing' || explicit) {
    view.lectureLogin = { target };
    view.lectureChecked = target;
    view.pendingInitialRestore = true;
    view.navigate(route.landing);
    return true;
  }
  return false;
}

module.exports = { lectureRoute, handleLectureLogin, checkLecture };
