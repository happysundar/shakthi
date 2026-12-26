const test = require('node:test');
const assert = require('node:assert/strict');
const { formatHeader, option } = require('../src/lib/callouts');

test('changing kind retains the selected icon, background, fold and formatted title', () => {
  let line = '> [!NOTE|wide]- **Read this**';
  line = formatHeader(line, 'icon', 'lucide-brain');
  line = formatHeader(line, 'bg', 'mint');
  line = formatHeader(line, 'kind', 'warning');
  assert.equal(line, '> [!warning|wide sh-icon-lucide-brain sh-bg-mint]- **Read this**');
  assert.equal(option(line.split('|')[1].split(']')[0], 'icon'), 'lucide-brain');
  assert.equal(formatHeader(line, 'bg', 'rose'), line.replace('mint', 'rose'));
  assert.equal(formatHeader(formatHeader(line, 'bg', ''), 'icon', ''), '> [!warning|wide]- **Read this**');
});

test('resetting the last appearance choice restores the original callout', () => {
  const original = '  >[!tip]+ (col:2) Tips';
  const styled = formatHeader(original, 'style', 'outline');
  assert.equal(styled, '  >[!tip|sh-style-outline]+ (col:2) Tips');
  assert.equal(formatHeader(styled, 'style', ''), original);
  assert.equal(formatHeader('> ordinary quote', 'kind', 'note'), '> ordinary quote');
});

const { conversion } = require('../src/lib/callouts');
function convert(text, start, end = start) {
  const lines = text.split('\n');
  return conversion({
    getCursor: side => { const [line, ch] = side === 'from' ? start : end; return { line, ch }; },
    getLine: i => lines[i], lineCount: () => lines.length,
  });
}
test('a quote keeps links and formatting without another quote level', () => {
  const quote = '> **CoT**\n> [source](https://example.org)';
  assert.equal(convert(quote, [1, 3]).text, '> [!quote]\n' + quote);
  assert.equal(convert('> [!tip]\n' + quote, [2, 2], [2, 5]), undefined);
});
test('paragraph boundaries, partial selection and end at next line', () => {
  assert.equal(convert('# A\none\ntwo\n\nthree', [2, 1]).text, '> [!note]\n> one\n> two');
  assert.equal(convert('abc', [0, 1], [0, 2]).text, '\n\n> [!note]\n> b\n\n');
  assert.equal(convert('one\n\ntwo\nthree', [0, 0], [3, 0]).text, '> [!note]\n> one\n>\n> two');
  assert.equal(convert('', [0, 0]), undefined);
});
test('tabbed note round trip preserves color, fold and icon', () => {
  const line = '> [!quote|sh-bg-mint sh-icon-book]- Title';
  assert.equal(formatHeader(formatHeader(line, 'style', 'tabbed-note'), 'style', ''), line);
});

test('a selection inside a quote leaves both surrounding fragments quoted', () => {
  assert.deepEqual(convert('> first middle last', [0, 8], [0, 14]), {
    from: { line: 0, ch: 8 }, to: { line: 0, ch: 14 },
    text: '\n\n> [!quote]\n> middle\n\n> ',
  });
});
