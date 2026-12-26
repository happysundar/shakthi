const test = require('node:test');
const assert = require('node:assert/strict');
const { readingOffset } = require('../src/lib/note-mode');
const { parseNoteOutline, activeOutlineItem, navigateToOutlineItem, createTocController } = require('../src/lib/note-toc');

test('a reading click maps into the selected Markdown section, including emphasis', () => {
  const source = 'Alpha bravo\n\n**Alpha bravo**';
  const start = source.indexOf('**');
  const pos = readingOffset(source, start, source.length, 'Alpha bravo', 6);
  assert.equal(source.slice(0, pos) + 'TEST ' + source.slice(pos), 'Alpha bravo\n\n**Alpha TEST bravo**');
});

test('ambiguous, transformed and stale click positions never pick an arbitrary offset', () => {
  for (const [source, text, position] of [
    ['one one', 'one', 1], ['&amp;', 'different', 2], ['abc', 'abc', 4], ['  ', '  ', 1],
  ]) assert.equal(readingOffset(source, 0, source.length, text, position), null);
  assert.equal(readingOffset('abc', 0, 9, 'abc', 1), null);
});

test('only Command and the primary mouse button request editing', () => {
  const { commandClick } = require('../src/lib/note-mode');
  const click = { button: 0, metaKey: true };
  assert.ok(commandClick(click));
  for (const extra of [{ button: 2 }, { ctrlKey: true }, { shiftKey: true }, { altKey: true },
    { metaKey: false, detail: 3 }]) assert.ok(!commandClick({ ...click, ...extra }));
});

test('Command-click on blank space from another pane focuses the note at EOF', async () => {
  const { installNoteMode } = require('../src/lib/note-mode');
  const target = { closest: () => null, ownerDocument: {} };
  const containerEl = { contains: el => el === target };
  let cursor, click, done;
  const view = {
    containerEl, data: 'first\nlast', getMode: () => mode, getViewType: () => 'markdown',
    getState: () => ({}), previewMode: { renderer: { previewEl: containerEl } },
    editor: { focus() {}, getValue: () => view.data, offsetToPos: n => n,
      setCursor: n => { cursor = n; }, getCursor: () => cursor, scrollIntoView() {} },
  };
  let mode = 'preview';
  const leaf = view.leaf = { view, parent: {}, getViewState: () => ({}),
    setViewState: s => { mode = s.state.mode; } };
  const workspace = { activeLeaf: {}, getLeavesOfType: () => [leaf],
    setActiveLeaf(l) { this.activeLeaf = l; }, on() {}, onLayoutReady() {} };
  const previous = [global.document, global.window];
  try {
    global.document = global.window = {};
    containerEl.querySelector = () => null;
    installNoteMode({ app: { workspace }, layout: { groups: { left: leaf.parent } },
      getActiveClassroom: () => true, registerEvent() {}, register() {},
      registerDomEvent(_, name, fn, capture) { if (name === 'click' && capture) click = fn; },
      run(fn) { done = fn(); } });
    click({ target, button: 0, metaKey: true, preventDefault() {}, stopPropagation() {} });
    await done;
    assert.equal(workspace.activeLeaf, leaf);
    assert.equal(mode, 'source');
    assert.equal(cursor, view.data.length);
  } finally {
    [global.document, global.window] = previous;
  }
});

test('parseNoteOutline extracts headings, videos, callouts, and image titles in order', () => {
  const md = [
    '![](Chapter%205%20-%20Agent%20Reasoning%20&%20Planning.mp4)',
    '',
    '# Reasoning',
    '## =={yellow}Decomposition== & [Planning](https://example.com)',
    '![[📚 Book Notes/AI Agents in Action/media/Chapter 5 - Reasoning Models.mp4]]',
    '> [!note|sh-style-tabbed-note sh-bg-blue] [ReAct - details](<https://livebook.manning.com/book/ch5>)',
    '> Body text',
    '![Single vs Agent Flow](Pasted%20image%2020261223234808.png)',
    '![](Pasted%20image%2020261222201534.png)',
    '*Figure 4.4 Various ways agents may coordinate execution*',
    '![[images/shakthi-video-13c8ffdf-e3c1-4d37-8edf-440127deff38.png|756]]',
    '[⏱ 01:25 - Intro to Agents](<https://youtube.com/watch?v=123#shakthi-t=85>)',
  ].join('\n');

  const { headings, media, items } = parseNoteOutline(md, 'Chapter 5 - Agent Reasoning & Planning');
  assert.equal(headings.length, 2);
  assert.equal(headings[0].title, 'Reasoning');
  assert.equal(headings[0].mediaCount, 0);
  assert.equal(headings[1].title, 'Decomposition & Planning');
  assert.equal(headings[1].mediaCount, 4);

  assert.equal(media.length, 5);
  assert.deepEqual(media.map(m => [m.category, m.title, m.section]), [
    ['video', 'Agent Reasoning & Planning', null],
    ['video', 'Reasoning Models', 'Decomposition & Planning'],
    ['image', 'Single vs Agent Flow', 'Decomposition & Planning'],
    ['image', 'Figure 4.4 Various ways agents may coordinate execution', 'Decomposition & Planning'],
    ['image', '01:25 - Intro to Agents', 'Decomposition & Planning'],
  ]);

  const callout = items.find(i => i.kind === 'callout');
  assert.ok(callout);
  assert.equal(callout.title, 'ReAct - details');
  assert.equal(callout.kindLabel, 'Note');

  assert.equal(activeOutlineItem(items, 5), callout);
});

test('navigateToOutlineItem scrolls both source editor and reading preview', () => {
  let cursorPos, scrolledRange, scrolledBlock;
  const sourceView = {
    getMode: () => 'source',
    editor: {
      setCursor(pos) { cursorPos = pos; },
      scrollIntoView(range) { scrolledRange = range; },
      focus() {},
    },
  };
  navigateToOutlineItem(sourceView, { kind: 'heading', line: 14 });
  assert.deepEqual(cursorPos, { line: 14, ch: 0 });
  assert.deepEqual(scrolledRange, { from: { line: 14, ch: 0 }, to: { line: 14, ch: 0 } });

  const targetEl = {
    scrollIntoView(opts) { scrolledBlock = opts; },
  };
  const previewView = {
    getMode: () => 'preview',
    previewMode: {
      renderer: {
        sections: [
          {
            lineStart: 10,
            lineEnd: 20,
            el: {
              isConnected: true,
              querySelector: sel => sel.includes('video') ? targetEl : null,
            },
          },
        ],
      },
    },
  };
  navigateToOutlineItem(previewView, { kind: 'media', line: 15 });
  assert.deepEqual(scrolledBlock, { behavior: 'smooth', block: 'start' });
});

test('createTocController attaches popover directly inside .sh-toc-wrap and fuses with the Contents button', () => {
  function makeEl(tag, doc) {
    const classes = new Set();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      ownerDocument: doc,
      parentElement: null,
      style: {},
      dataset: {},
      textContent: '',
      children,
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        contains: c => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      append: (...nodes) => {
        for (const n of nodes) {
          n.parentElement = el;
          children.push(n);
        }
      },
      remove() {
        if (!el.parentElement) return;
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      },
      contains(target) {
        for (let cur = target; cur; cur = cur.parentElement) if (cur === el) return true;
        return false;
      },
      getBoundingClientRect: () => ({ left: 260, right: 350, top: 10, bottom: 37 }),
      querySelectorAll(sel) {
        const out = [];
        const walk = node => {
          for (const ch of node.children) {
            if (sel === 'button' && ch.tagName === 'BUTTON') out.push(ch);
            if (sel === '.sh-toc-media-btn' && ch.classList.contains('sh-toc-media-btn')) out.push(ch);
            if (sel === '.sh-toc-row' && ch.classList.contains('sh-toc-row')) out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        if (sel === '[aria-current="true"]') {
          return el.querySelectorAll('button').find(b => b.getAttribute('aria-current') === 'true') || null;
        }
        return el.querySelectorAll(sel)[0] || null;
      },
      focus() {},
    };
    return el;
  }

  const doc = {
    createElement: tag => makeEl(tag, doc),
    addEventListener() {},
  };
  doc.body = makeEl('body', doc);
  const wrap = makeEl('div', doc);
  wrap.className = 'sh-toc-wrap';
  const trigger = makeEl('button', doc);
  trigger.className = 'sh-toc-action';
  wrap.append(trigger);
  doc.body.append(wrap);

  const previous = [global.document, global.window];
  try {
    global.document = doc;
    global.window = { innerWidth: 800, innerHeight: 700, addEventListener() {} };
    const view = {
      file: { basename: 'Chapter 5 - Agent Reasoning & Planning' },
      getMode: () => 'source',
      editor: {
        getValue: () => '# Reasoning\n![[media/Chapter 5 - COT vs ReAct.mp4]]\n> [!note] Key idea',
        getCursor: () => ({ line: 0, ch: 0 }),
      },
    };
    const toc = createTocController({}, (el, name) => { el.dataset.icon = name; });
    toc.toggle(view, trigger, wrap);

    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.ok(wrap.classList.contains('is-open'));
    const popover = wrap.children.find(c => c.classList.contains('sh-toc-popover'));
    assert.ok(popover, 'popover is mounted directly inside .sh-toc-wrap');
    const mediaBtns = popover.querySelectorAll('.sh-toc-media-btn');
    assert.equal(mediaBtns.length, 1);
    assert.equal(mediaBtns[0].children[1].textContent, 'COT vs ReAct');
    assert.equal(popover.querySelectorAll('.sh-toc-row').length, 2);

    toc.toggle(view, trigger, wrap);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.ok(!wrap.classList.contains('is-open'));
    assert.equal(wrap.children.find(c => c.classList.contains('sh-toc-popover')), undefined);
  } finally {
    [global.document, global.window] = previous;
  }
});


