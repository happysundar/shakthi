// Runs inside the reader. Lightboxes often put a transparent zoom layer over the figure.
function waitForFigure() {
  window.__shakthiStopFigure?.();
  return new Promise(resolve => {
    function finish(hit) {
      window.removeEventListener('contextmenu', onMenu, true);
      delete window.__shakthiStopFigure;
      resolve(hit);
    }
    function onMenu(event) {
      if (!event.isTrusted || event.shiftKey || event.target.isContentEditable ||
          event.target.closest('input,textarea,select')) return;
      const { clientX: x, clientY: y } = event;
      const stack = document.elementsFromPoint(x, y);
      const link = event.target.closest('a[href]');
      const video = stack.find(el => el.matches('video')) ||
        (link && /^https?:$/.test(link.protocol) && /\.(mp4|webm|mov)$/i.test(link.pathname) ? link : null);
      const image = stack.find(el => el.matches('img,canvas,svg')) ||
        stack.find(el => (el === event.target || el.matches('[role=img]')) &&
          getComputedStyle(el).backgroundImage.startsWith('url('));
      const thumbnail = video && video === link && image?.matches('img');
      const figure = thumbnail ? image : video || image;
      if (!figure) return;
      const r = figure.getBoundingClientRect();
      const left = Math.max(0, Math.floor(r.left)), top = Math.max(0, Math.floor(r.top));
      const width = Math.min(innerWidth, Math.ceil(r.right)) - left;
      const height = Math.min(innerHeight, Math.ceil(r.bottom)) - top;
      if (!width || !height) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.__shakthiFigure = new WeakRef(image || figure);
      const hit = { x, y, left, top, width, height, direct: event.target.matches('img') };
      const animContainer = figure.closest?.('.browsable-animation-v2, .has-browsable-animation, .figure-container');
      if (animContainer) {
        const figTitle = animContainer.querySelector('h5, figcaption')?.textContent?.trim();
        const steps = [...animContainer.querySelectorAll('button._step')];
        let stepIdx = steps.findIndex(btn =>
          btn.matches('._active, ._current, [aria-current="true"], [aria-pressed="true"]') ||
          /active|current|playing/i.test(btn.className));
        if (stepIdx < 0) {
          stepIdx = steps.findLastIndex(btn => {
            const fill = btn.previousElementSibling;
            return fill?.classList?.contains('_fill') && parseFloat(fill.style?.width || '0') > 0;
          });
        }
        const stepBtn = stepIdx >= 0 ? steps[stepIdx] : null;
        const stepTitle = stepBtn?.title || stepBtn?.getAttribute('aria-label') || '';
        const caption = [figTitle, stepTitle ? (stepIdx >= 0 ? `Step ${stepIdx + 1}: ${stepTitle}` : stepTitle) : '']
          .filter(Boolean).join(' · ');
        if (caption) hit.caption = caption.slice(0, 240);
      }
      if (video) {
        hit.video = true;
        if (thumbnail) hit.thumbnail = true;
        hit.selection = event.timeStamp;
        window.__shakthiVideoSelection = hit.selection;
        window.__shakthiVideoTarget = new WeakRef(video);
      }
      finish(hit);
    }
    window.__shakthiStopFigure = () => finish(null);
    window.addEventListener('contextmenu', onMenu, true);
  });
}

function figurePng() {
  const el = window.__shakthiFigure?.deref();
  if (!el?.isConnected) return null;
  if (!el.matches('img,canvas')) return '';
  const width = el.naturalWidth || el.width, height = el.naturalHeight || el.height;
  if (!width || !height || width * height > 16000000) return '';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(el, 0, 0);
    return canvas.toDataURL('image/png');
  } catch { return ''; } // Cross-origin images can still be copied from the rendered page.
}

async function captureFigureBytes(guest, hit, electron) {
  const { left, top, width, height } = hit;
  const png = await guest.executeJavaScript(`(${figurePng})()`);
  if (png == null) throw Error('The image changed. Right-click it again.');
  if (png) {
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(png);
    if (m) return Buffer.from(m[1], 'base64');
    if (electron?.nativeImage) {
      const img = electron.nativeImage.createFromDataURL(png);
      if (!img.isEmpty()) return img.toPNG();
    }
  }
  const captured = await guest.capturePage?.({ x: left, y: top, width, height });
  if (captured && !captured.isEmpty?.()) {
    if (typeof captured.toPNG === 'function') return captured.toPNG();
  }
  throw Error('Could not capture this image.');
}

async function copyFigure(guest, hit, electron) {
  const { x, y, left, top, width, height } = hit;
  if (hit.direct && typeof guest.copyImageAt === 'function') {
    await guest.copyImageAt(x, y);
    return;
  }
  const png = await guest.executeJavaScript(`(${figurePng})()`);
  if (png == null) throw Error('The image changed. Right-click it again.');
  const image = png ? electron.nativeImage.createFromDataURL(png) :
    await guest.capturePage({ x: left, y: top, width, height });
  if (image.isEmpty()) throw Error('Could not copy this image.');
  electron.clipboard.writeImage(image);
}

function installImageCopy(guest, plugin) {
  const { Menu, Notice } = require('obsidian');
  let disposed = false, generation = 0, menu;
  async function listen() {
    const current = ++generation;
    let hit;
    try { hit = await guest.executeJavaScript(`(${waitForFigure})()`); }
    catch { return; } // Re-arm on dom-ready after navigation.
    if (!hit || disposed || current !== generation || !guest.isConnected) return;
    const bounds = guest.getBoundingClientRect();
    if (![hit.x, hit.y, hit.left, hit.top, hit.width, hit.height].every(Number.isFinite) ||
        hit.x < 0 || hit.y < 0 || hit.x > bounds.width || hit.y > bounds.height ||
        hit.left < 0 || hit.top < 0 || hit.width <= 0 || hit.height <= 0 ||
        hit.width > 16384 || hit.height > 16384) return;
    menu?.hide();
    const opened = menu = new Menu();
    const active = () => !disposed && guest.isConnected && menu === opened;
    if (hit.video) {
      menu.addItem(item => item.setTitle('Copy video into study note').setIcon('video').onClick(() => {
        if (active()) plugin.embedVideo(guest, hit.selection);
      }));
    }
    if (!hit.video || hit.thumbnail) {
      menu.addItem(item => item.setTitle('Copy image').setIcon('copy').onClick(() => plugin.run(async () => {
        if (!active()) return;
        await copyFigure(guest, hit, require('electron'));
        new Notice('Image copied', 1500);
      })));
      if (plugin.insertFigure) {
        menu.addItem(item => item.setTitle('Insert image into study note').setIcon('image-plus').onClick(() => {
          if (active()) plugin.insertFigure(guest, hit);
        }));
      }
    }
    menu.showAtPosition({ x: bounds.left + hit.x, y: bounds.top + hit.y });
    void listen();
  }
  function ready() {
    menu?.hide();
    menu = null;
    void listen();
  }
  guest.addEventListener('dom-ready', ready);
  void listen();
  return () => {
    disposed = true;
    menu?.hide();
    guest.removeEventListener('dom-ready', ready);
    if (guest.isConnected) guest.executeJavaScript('window.__shakthiStopFigure?.(); delete window.__shakthiFigure; delete window.__shakthiVideoSelection; delete window.__shakthiVideoTarget').catch(() => {});
  };
}

module.exports = { installImageCopy, waitForFigure, figurePng, copyFigure, captureFigureBytes };
