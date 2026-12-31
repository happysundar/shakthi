const test = require('node:test');
const assert = require('node:assert/strict');
const { renderOutline } = require('../src/lib/outline');

function row(material) {
  const children = [];
  const element = () => ({
    dataset: {}, classList: { add() {} }, setAttribute() {}, prepend() {},
    createSpan: element, createDiv: element,
    createEl(tag, options) {
      const child = { ...element(), ...options };
      children.push(child);
      return child;
    },
  });
  let opens = 0;
  const button = element();
  button.onclick = () => opens++;
  const room = { expandedOutlines: ['book'] };
  const explorer = { plugin: { store: { save() {} } }, run: fn => fn(), refresh() {} };
  renderOutline({ material: { key: 'book', files: [], ...material }, button, room,
    wrap: { ...element(), parentElement: element() }, explorer, icon() {} });
  button.onclick();
  assert.equal(opens, 1);
  assert.deepEqual(room.expandedOutlines, ['book']);
  return { children, room };
}

test('O’Reilly home with an attached PDF has no empty disclosure or Open book fallback', () => {
  const { children } = row({ url: 'https://learning.oreilly.com/home/', extras: [{ pdf: 'Feature Store.pdf' }] });
  assert.deepEqual(children, []);
});

test('publisher title opens separately from the table of contents disclosure', async () => {
  const { children, room } = row({ url: 'https://learning.oreilly.com/library/view/book/123/' });
  assert.deepEqual(children.map(c => c.cls || c.text), ['sh-book-toggle', 'Read table of contents']);
  await children[0].onclick();
  assert.deepEqual(room.expandedOutlines, []);
});
