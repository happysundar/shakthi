const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildTree, target, webNotes, collect, refreshWebBook } = require('../src/lib/web-outline');
const m = 'https://livebook.manning.com/book/agents';
const o = 'https://learning.oreilly.com/library/view/agents/1234/';
const links = [
  { title: 'First', url: m + '/chapter-1', section: 'chapter-1' },
  { title: 'Section', url: m + '/chapter-1/10', section: '1.1' },
  { title: 'Detail', url: m + '/chapter-1/12', section: '1.1.1' },
  { title: 'Second', url: m + '/chapter-2', section: 'chapter-2' },
];

test('Manning preserves nested section destinations and ignores duplicates and other books', () => {
  const tree = buildTree(m, [...links, links[1], { title: 'Other', url: m + '-other/chapter-1' }]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].children[0].url, links[2].url);
  assert.equal(tree[1].title, 'Second');
});

test('O’Reilly chapters group by part while front matter and appendices stay at the root', () => {
  const tree = buildTree(o, ['preface01','part01','ch01','ch02','part02','ch03','app01']
    .map(title => ({ title, url: o + title + '.html' })));
  assert.deepEqual(tree.map(node => node.children.length), [0, 2, 1, 0]);
  assert.equal(tree[2].children[0].url, o + 'ch03.html');
});

test('only book-local destinations survive without session parameters', () => {
  assert.equal(target(o, o + 'ch01.html?token=secret#head'), o + 'ch01.html#head');
  for (const url of ['javascript:void(0)', o + '../other/ch01.html', m + '/chapter-1', o + '%2Fother', o.replace('https:', 'http:')])
    assert.equal(target(o, url), null);
});

test('associate unique chapter numbers, preserving ambiguous notes separately', () => {
  const roots = buildTree(m, links);
  const files = ['Chapter 1 - A', 'Chapter 2 - B', 'Chapter 2 - C'].map(basename => ({ basename }));
  const matches = webNotes({ files, url: m }, roots);
  assert.equal(matches.get(roots[0]), files[0]);
  assert.equal(matches.get(roots[1]), null);
});

function readerFor(results, site) {
  const calls = [];
  return { calls, ready: true, currentUrl: () => m, websiteEntry: () => site,
    wv: { executeJavaScript: async code => {
      calls.push(code.split('\n').at(-1));
      return results.shift();
    } } };
}

test('only closes the table of contents when extraction opened it', async () => {
  const open = readerFor([links]);
  assert.equal((await collect(open, m)).length, 2);
  assert.equal(open.calls.length, 1);
  const closed = readerFor([{ opened: true }, links]);
  await collect(closed, m);
  assert.match(closed.calls.at(-1), /"close"/);
});

test('failed persistence does not replace an existing outline', async () => {
  const site = { url: m };
  const key = 'web:' + m;
  const before = { [key]: [{ title: 'Saved' }] };
  const room = { websites: [site], webOutlines: before };
  const reader = readerFor([links], site);
  const plugin = { getActiveClassroom: () => room, store: { save: async () => { throw Error('save failed'); } },
    webviewManager: { views: [reader], native: new Map() } };
  await assert.rejects(refreshWebBook({ plugin }, room, { url: m, key, value: site }), /save failed/);
  assert.equal(room.webOutlines, before);
});
