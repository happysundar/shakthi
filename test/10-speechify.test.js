const test = require('node:test');
const assert = require('node:assert/strict');
const { selectParagraph, pdfParagraph, play } = require('../src/lib/speechify');

test('PDF Option-click selects adjacent text runs without crossing paragraphs or columns', () => {
  const runs = [];
  const layer = { querySelectorAll: () => runs };
  const selected = [];
  const doc = {
    hasFocus: () => true,
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    createRange: () => ({ setStartBefore: s => selected.push(s), setEndAfter: s => selected.push(s) }),
  };
  function run(top, left, right) {
    runs.push({
      ownerDocument: doc, textContent: 'Text', querySelector: () => null,
      closest: selector => selector.includes('.textLayer') ? layer : null,
      contains(node) { return node === this; },
      getBoundingClientRect: () => ({ top, bottom: top + 12, height: 12, left, right }),
    });
  }
  run(0, 0, 200);
  run(30, 0, 90);
  run(30, 94, 200);
  run(45, 0, 190);
  run(60, 0, 100);
  run(75, 18, 200);
  run(75, 240, 420);
  const event = { target: runs[3], button: 0, altKey: true, isTrusted: true,
    preventDefault() {}, stopPropagation() {} };
  assert.equal(selectParagraph(event, '.markdown-reading-view', pdfParagraph), true);
  assert.deepEqual(selected, [runs[1], runs[4]]);
  assert.equal(pdfParagraph({ target: { closest: () => layer } }), null);
});

test('only a trusted Option-click selects the whole paragraph, never links or editable text', () => {
  let selected;
  const paragraph = {
    textContent: 'Read this.',
    ownerDocument: {
      hasFocus: () => true,
      getSelection: () => ({ removeAllRanges() {}, addRange(range) { selected = range.node; } }),
      createRange: () => ({ selectNodeContents(node) { this.node = node; } }),
    },
  };
  const event = {
    isTrusted: true, button: 0, altKey: true,
    target: { closest: selector => selector.startsWith('p,') ? paragraph : null },
    preventDefault() {}, stopPropagation() {},
  };
  for (const override of [{ isTrusted: false }, { altKey: false }, { metaKey: true },
    { target: { isContentEditable: true } }, { target: { closest: () => ({}) } }]) {
    assert.equal(selectParagraph({ ...event, ...override }), false);
  }
  assert.equal(selected, undefined);
  assert.equal(selectParagraph(event), true);
  assert.equal(selected, paragraph);
});

test('Speechify uses a fixed foreground-only shortcut, with no selected text argument', async () => {
  await play((bin, args, options, done) => {
    assert.equal(bin, '/usr/bin/osascript');
    assert.equal(args.length, 2);
    assert.match(args[1], /frontmost.*md\.obsidian/);
    assert.match(args[1], /key code 0 using \{option down\}/);
    done();
  });
  await assert.rejects(play((bin, args, opts, done) => done(new Error())), /Accessibility/);
});
