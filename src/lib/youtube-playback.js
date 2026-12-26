// Runs in the guest. YouTube can reuse the same video element between lectures.
function pauseOnLoad() {
  const url = new URL(location.href);
  const parts = url.pathname.split('/').filter(Boolean);
  const id = url.searchParams.get('v')
    || (url.hostname === 'youtu.be' ? parts[0] : null)
    || (['shorts', 'embed', 'live'].includes(parts[0]) ? parts[1] : null);
  if (!id || (window.__shakthiLecture?.id === id && window.__shakthiLecture?.released)) return;
  window.__shakthiLecture?.controller?.abort();
  const controller = new AbortController();
  window.__shakthiLecture = { id, controller, released: false };
  const options = { capture: true, signal: controller.signal };
  const pause = video => {
    if (video.matches?.('video')) {
      video.autoplay = false;
      if (!video.paused) video.pause();
    }
  };
  const onMedia = event => pause(event.target);
  document.addEventListener('play', onMedia, options);
  document.addEventListener('playing', onMedia, options);
  document.querySelectorAll('video').forEach(pause);
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches?.('video')) pause(node);
          node.querySelectorAll?.('video').forEach(pause);
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    controller.signal.addEventListener('abort', () => observer.disconnect());
  }
  if (typeof setInterval !== 'undefined') {
    let ticks = 0;
    const poll = setInterval(() => {
      if (controller.signal.aborted || ++ticks > 30) return clearInterval(poll);
      document.querySelectorAll('video').forEach(pause);
    }, 100);
    controller.signal.addEventListener('abort', () => clearInterval(poll));
  }
  // Release before YouTube handles the first intentional play gesture.
  const release = event => {
    if (!event.isTrusted) return;
    if (event.type === 'keydown') {
      if (![' ', 'k', 'K', 'Enter', 'MediaPlayPause'].includes(event.key) ||
          event.target.closest?.('input,textarea,[contenteditable=true]')) return;
    } else if (!event.target.closest?.('video,.ytp-play-button,.ytp-large-play-button,.html5-video-player')) return;
    window.__shakthiLecture = { id, released: true };
    controller.abort();
  };
  for (const type of ['pointerdown', 'click', 'keydown']) document.addEventListener(type, release, options);
}

function clearLectureAutoplayGuard() {
  window.__shakthiLecture?.controller?.abort();
  delete window.__shakthiLecture;
}

module.exports = { pauseOnLoad, clearLectureAutoplayGuard };