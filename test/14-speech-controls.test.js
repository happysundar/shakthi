const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { selectedRange, selectionControls, waitForClick, selectParagraph, installSpeechify } = require('../src/lib/speechify');
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { waitForFigure, copyFigure } = require('../src/lib/image-copy');
const { readVideo } = require('../src/lib/video-import');
const { resizeSection } = require('../src/lib/image-resize');

// Drive real trusted mouse and keyboard events in a disposable local document.
async function browser(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shakthi-speech-'));
  const child = spawn(chrome, ['--headless', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.kill()) await once(child, 'exit');
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  let id = 0, buffer = '', sessionId;
  const pending = new Map();
  child.stdio[4].setEncoding('utf8').on('data', chunk => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop();
    for (const message of messages) {
      const response = JSON.parse(message);
      pending.get(response.id)?.(response);
      pending.delete(response.id);
    }
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      pending.set(++id, response => response.error ? reject(Error(response.error.message)) : resolve(response.result));
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  await send('Page.bringToFront');
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw Error(result.description);
    return result.value;
  };
  return { send, evaluate };
}

test('Reading view resizes the existing image once, supports cancel and reset, and leaves Live Preview alone',
  { skip: !fs.existsSync(chrome), timeout: 20000 }, async t => {
    const { send, evaluate } = await browser(t);
    const css = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
    const move = (x, y, buttons = 0) => send('Input.dispatchMouseEvent',
      { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
    const press = (type, x, y, clickCount = 1) => send('Input.dispatchMouseEvent',
      { type, x, y, button: 'left', clickCount, buttons: type === 'mousePressed' ? 1 : 0 });
    const code = fs.readFileSync(path.resolve(__dirname, '../src/lib/image-resize.js'), 'utf8');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 600, deviceScaleFactor: 1, mobile: false });
    await evaluate(`
      const module = {};
      ${code}
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css)};
      document.body.innerHTML = '<div class="markdown-reading-view"><p><span class="image-embed" src="figure.png"><img width="180" height="90"></span></p></div>';
      document.body.style = '--interactive-accent:purple;--background-primary:white;margin:0';
      const el = document.querySelector('p'), img = document.querySelector('img');
      const canvas = document.createElement('canvas');
      canvas.width = 400; canvas.height = 200;
      img.src = canvas.toDataURL();
      let note = '![[figure.png|180]]', writes = 0;
      const file = { path:'book.md', extension:'md', stat:{mtime:1} };
      const vault = {getAbstractFileByPath: () => file, process(f, fn) {note = fn(note); writes++;}};
      installImageResize({app:{vault}, register(fn){window.cleanup=fn}, run: fn => fn(),
        registerDomEvent: (el,...args) => el.addEventListener(...args),
        registerMarkdownPostProcessor: fn => fn(el, {sourcePath:file.path,getSectionInfo:()=>({lineStart:0,lineEnd:0})})});
      const grip = () => document.querySelector('.shakthi-image-resize button');
      void 0`);
    await send('Runtime.evaluate', { expression: 'img.decode()', awaitPromise: true });
    await move(300, 400);
    await move(30, 40);
    const start = await evaluate('grip()?.getBoundingClientRect().toJSON()');
    assert.equal(start?.width, 28);
    const x = start.x + 14, y = start.y + 14;
    await move(x, y);
    await press('mousePressed', x, y);
    await move(x + 60, y + 30, 1);
    assert.deepEqual(await evaluate('[img.width,img.height,writes,document.images.length]'), [240,120,0,1]);
    await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape' });
    await press('mouseReleased', x + 60, y + 30);
    assert.deepEqual(await evaluate('[img.width,writes]'), [180,0]);
    await evaluate('document.body.style.setProperty("--background-primary","black")');
    await move(30, 40);
    await move(x, y);
    await press('mousePressed', x, y);
    await move(x + 40, y + 20, 1);
    await press('mouseReleased', x + 40, y + 20);
    assert.deepEqual(await evaluate('[note,writes,img.width,document.images.length]'), ['![[figure.png|220]]',1,220,1]);
    await evaluate('img.parentNode.focus()');
    await send('Input.dispatchKeyEvent', { type:'keyDown', key:'0' });
    assert.equal(await evaluate('note'), '![[figure.png]]');
    await evaluate('el.parentNode.className="markdown-source-view"');
    await move(30, 40);
    assert.equal(await evaluate('!!grip()'), false);
    await evaluate('cleanup()');
  });

test('resize only the matching occurrence, preserving alt text, URLs, aliases and neighboring notes', () => {
  const section = { lineStart: 1, lineEnd: 1 };
  const text = 'title\r\n![[a.png|200]] ![[a.png|alias|300x150]]\r\n![[a.png]]';
  assert.equal(resizeSection(text, section, 'a.png', 1, 2, 240), text.replace('300x150', '240'));
  assert.throws(() => resizeSection(text, section, 'a.png', 0, 1, 250), /safely/);
  const md = 'Title\n![alt](<images/a b.png> "title")';
  const sized = resizeSection(md, section, 'images/a%20b.png', 0, 1, 100);
  assert.equal(sized, md.replace('alt', 'alt|100'));
  assert.equal(resizeSection(sized, section, 'images/a b.png', 0, 1, null), md);
  const url = 'https://example.org/image(2).jpg';
  assert.equal(resizeSection('Title\n![](' + url + ')', section, url, 0, 1, 80), 'Title\n![80](' + url + ')');
  assert.equal(resizeSection('Title\n![80](' + url + ')', section, url, 0, 1, null), 'Title\n![](' + url + ')');
});

test('right-click selects the specific video behind player controls and reads a complete file only',
  { skip: !fs.existsSync(chrome), timeout: 20000 }, async t => {
    const { send, evaluate } = await browser(t);
    await evaluate(`
      document.body.innerHTML = '<video></video><video preload="none" style="position:absolute;inset:0;width:320px;height:180px"></video><div style="position:absolute;inset:0"><svg width="64" height="64"></svg></div>';
      const player = document.querySelectorAll('video')[1];
      const bytes = new Uint8Array([26,69,223,163,0,1,2,3,4,5,6,7,8,9,10,11]);
      player.src = URL.createObjectURL(new Blob([bytes], {type:'video/webm'}));
      window.hit = null;
      (${waitForFigure})().then(h => window.hit = h);
      void 0`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, button: 'right', clickCount: 1, x: 44, y: 44 });
    }
    assert.equal(await evaluate('hit.video'), true);
    const read = async limit => (await send('Runtime.evaluate', {
      expression: `(${readVideo})(${limit},hit.selection).then(data => data && [...new Uint8Array(data)])`,
      awaitPromise: true, returnByValue: true,
    })).result.value;
    assert.deepEqual(await read(20), await evaluate('[...bytes]'));
    assert.equal(await read(10), null);
    await evaluate('player.remove()');
    assert.equal(await read(20), null);
  });

test('MP4 links, thumbnail links and unloaded video sources use the video action',
  { skip: !fs.existsSync(chrome), timeout: 20000 }, async t => {
    const { send, evaluate } = await browser(t);
    await evaluate(`
      window.url = 'https://example.invalid/lesson.MP4?chapter=4#t=2';
      window.fetch = async src => {
        if (src !== window.url) throw Error('Unexpected source');
        return new Response(new Uint8Array([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]),
          {headers: {'Content-Type':'application/octet-stream'}});
      }; void 0`);
    for (const html of [
      '<a><span>Lesson</span></a>',
      '<a><img width="120" height="80" alt="Lesson"></a>',
      '<video preload="none"><source type="video/mp4"></video>',
    ]) {
      await evaluate(`
        document.body.innerHTML = ${JSON.stringify(html)};
        if (document.querySelector('a')) document.querySelector('a').href = window.url;
        else document.querySelector('source').src = window.url;
        window.hit = null;
        (${waitForFigure})().then(h => window.hit = h);
        void 0`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, button: 'right', clickCount: 1, x: 14, y: 15 });
      }
      assert.equal(await evaluate('hit?.video'), true, html);
      assert.equal(await evaluate('!!hit.thumbnail'), html.includes('<img'));
      const data = await send('Runtime.evaluate', {
        expression: `(${readVideo})(1024,hit.selection).then(data => data?.byteLength)`,
        awaitPromise: true, returnByValue: true,
      });
      assert.equal(data.result.value, 16, html);
    }
  });

test('right-clicking an enlarged figure under a zoom layer copies the original PNG, not its URL',
  { skip: !fs.existsSync(chrome), timeout: 20000 }, async t => {
    const { send, evaluate } = await browser(t);
    await evaluate(`
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 480;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ef1234'; ctx.fillRect(0,0,640,480);
      const original = canvas.toDataURL();
      document.body.innerHTML = '<img style="position:absolute;left:10px;top:20px;width:320px;height:240px"><div style="position:absolute;inset:0"></div>';
      document.images[0].src = original;
      window.hit = null;
      (${waitForFigure})().then(h => window.hit = h);
      document.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation() });
      void 0`);
    const click = async (x, y, modifiers = 0) => {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, button: 'right', clickCount: 1, x, y, modifiers });
      }
    };
    await click(4, 4);
    await click(100, 100, 8);
    assert.equal(await evaluate('hit'), null);
    await click(100, 100);
    const hit = await evaluate('hit');
    assert.deepEqual(hit, { x: 100, y: 100, left: 10, top: 20, width: 320, height: 240, direct: false });
    let copied;
    const electron = {
      nativeImage: { createFromDataURL: png => ({ png, isEmpty: () => false }) },
      clipboard: { writeImage: image => { copied = image.png; } },
    };
    await copyFigure({ executeJavaScript: evaluate }, hit, electron);
    assert.match(copied, /^data:image\/png;base64,/);
    assert.equal(copied, await evaluate('original'));
    const guest = {
      executeJavaScript: async () => '',
      capturePage: async rect => {
        assert.deepEqual(rect, { x: 10, y: 20, width: 320, height: 240 });
        return { isEmpty: () => false, png: 'rendered pixels' };
      },
    };
    await copyFigure(guest, hit, electron);
    assert.equal(copied, 'rendered pixels');
  });

test('reader toolbar keeps the selection, explains empty reads and cleans up on unload',
  { skip: !fs.existsSync(chrome), timeout: 20000 }, async t => {
    const { send, evaluate } = await browser(t);
    const css = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
    await evaluate(`
      const process = {platform:'darwin'};
      const notices = [], spoken = [], cleanup = [], events = {};
      const require = () => ({
        getIcon: () => document.createElementNS('http://www.w3.org/2000/svg','svg'),
        Notice: class { constructor(message) { notices.push(message); } }
      });
      function play() { spoken.push(String(getSelection())); }
      ${selectedRange}; ${selectionControls}; ${waitForClick}; ${selectParagraph};
      function pdfParagraph() {}
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css)};
      document.body.innerHTML = '<div id="header"></div><div class="markdown-reading-view"><p>Read me</p></div>';
      const view = {
        getViewType: () => 'markdown', contentEl: document.querySelector('.markdown-reading-view'),
        addAction(icon,label,run) {
          const b = document.createElement('div');
          b.className = 'clickable-icon';
          b.style = 'width:32px;height:32px';
          b.onclick = run;
          return document.querySelector('#header').appendChild(b);
        }
      };
      const workspace = { iterateAllLeaves: fn => fn({view}), getLeavesOfType: () => [],
        onLayoutReady: fn => fn(), on: (name,fn) => events[name] = fn };
      (${installSpeechify})({app:{workspace}, registerEvent(){}, register: fn => cleanup.push(fn), run: fn => fn()});
      events['layout-change']();
      const button = document.querySelector('.shakthi-speech-action');
      button.focus();`);
    assert.equal(await evaluate('document.querySelectorAll(".shakthi-speech-action").length'), 1);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', windowsVirtualKeyCode: 13 });
    assert.match(await evaluate('notices[0]'), /Select text/);
    assert.equal(await evaluate('spoken.length'), 0);
    await evaluate('getSelection().selectAllChildren(document.querySelector("p"))');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, x: 20, y: 20 });
    }
    assert.deepEqual(await evaluate('spoken'), ['Read me']);
    for (const [scope, study] of [['markdown-reading-view', true], ['markdown-reading-view', false], ['pdfViewer', false]]) {
      const { x, y } = await evaluate(`
        document.body.classList.toggle('sh-note-mode', ${study});
        view.contentEl.className = '${scope}';
        getSelection().selectAllChildren(document.querySelector('p'));
        var rect = getSelection().getRangeAt(0).getBoundingClientRect();
        ({ x: rect.left + 4, y: rect.top + 4 })`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, button: 'right', clickCount: 1, x, y });
      }
      assert.deepEqual(await evaluate('[...document.querySelector(".shakthi-speech").children].map(b => b.textContent)'),
        study ? ['Read aloud with Speechify', 'Copy'] : ['Read aloud with Speechify', 'Quote in study note', 'Copy']);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', windowsVirtualKeyCode: 27 });
    }
    assert.equal(await evaluate('cleanup.forEach(fn => fn()); button.isConnected'), false);
  });

test('reader selection and web guest preserve text through speaker and right-click menu',
  { skip: !fs.existsSync(chrome), timeout: 20000 }, async t => {
    const { send, evaluate } = await browser(t);
    const mouse = (type, x, y, button = 'left') => send('Input.dispatchMouseEvent',
      { type, x, y, button, buttons: type === 'mouseReleased' ? 0 : button === 'left' ? 1 : 2, clickCount: 1 });
    const key = key => send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key === 'Enter' ? '\r' : '', windowsVirtualKeyCode: key === 'Enter' ? 13 : 27 });
    const panel = 'document.querySelector(".shakthi-speech")';
    for (const guest of [false, true]) {
      await send('Emulation.setDeviceMetricsOverride', { width: guest ? 280 : 720, height: 360, deviceScaleFactor: 1, mobile: false });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: guest ? 'dark' : 'light' }] });
      await evaluate(`
        document.body.innerHTML = '<p class="textLayer" style="margin:80px 0;font:16px monospace">Read this paragraph please</p>';
        window.spoken = [];
        window.args = [${selectionControls}, ${selectedRange}, 'Read aloud with Speechify', '<svg xmlns="http://www.w3.org/2000/svg"/>'];
        window.speak = () => spoken.push(String(getSelection()));
        window.arm = () => (${waitForClick})(${selectParagraph},...args).then(ok => {if(ok) {speak(); arm()}});
        if (${guest}) arm(); else window.dispose = args[0](() => args[1]('.textLayer'), speak, args[2], args[3]);
        void 0`);
      for (const menu of [false, true]) {
        await evaluate('getSelection().removeAllRanges()');
        await mouse('mousePressed', 9, 90);
        await mouse('mouseMoved', 142, 90);
        await mouse('mouseReleased', 142, 90);
        const text = await evaluate('String(getSelection())');
        assert.match(text, /^Read this/);
        const box = await evaluate(`${panel}?.getBoundingClientRect().toJSON()`);
        assert.equal(box?.width, 32);
        assert.ok(box.bottom < 80);
        await evaluate(`${panel}.firstChild.click()`);
        assert.equal(await evaluate('spoken.length'), Number(menu));
        if (menu) {
          await mouse('mousePressed', 100, 90, 'right');
          await mouse('mouseReleased', 100, 90, 'right');
          assert.equal(await evaluate('document.activeElement.textContent'), 'Read aloud with Speechify');
          assert.ok(await evaluate(`${panel}.getBoundingClientRect().right <= innerWidth`));
          await key('Enter');
        } else {
          await mouse('mousePressed', box.x + 10, box.y + 10);
          await mouse('mouseReleased', box.x + 10, box.y + 10);
        }
        assert.deepEqual(await evaluate('spoken'), Array(menu ? 2 : 1).fill(text));
        assert.equal(await evaluate(`!!${panel}`), false);
      }
      await evaluate(guest ? 'window.__shakthiStopSpeechClick()' : 'dispose()');
    }
  });
