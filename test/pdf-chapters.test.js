const test = require('node:test');
const assert = require('node:assert/strict');
const { libraryFor } = require('../src/lib/classroom-library');
const { suggestedNote } = require('../src/lib/pdf-chapters');

test('split PDFs and chapter notes are grouped only while their parent is present', () => {
  const explorer = { plugin: { bookNotes: { folder: () => null, chapters: () => [] } } };
  const active = { websites: [], pdfPaths: ['Full.pdf', 'One.pdf', 'Two.pdf'], notePaths: ['One.md', 'Three.md', 'Topic.md'] };
  const room = { pdfChapters: { 'Full.pdf': [
    { title: 'One', pdf: 'One.pdf', note: 'One.md' },
    { title: 'Two', pdf: 'Two.pdf' },
    { title: 'Three', note: 'Three.md' },
  ] } };
  const library = libraryFor(explorer, room, active);
  assert.deepEqual(library.books.map(b => b.pdf), ['Full.pdf']);
  assert.deepEqual(library.books[0].parts.map(p => p.title), ['One', 'Two', 'Three']);
  assert.deepEqual(library.topicPaths, ['Topic.md']);
  const restored = libraryFor(explorer, room, { ...active, pdfPaths: active.pdfPaths.slice(1) });
  assert.deepEqual(restored.books.map(b => b.pdf), ['One.pdf', 'Two.pdf']);
  assert.deepEqual(restored.topicPaths, active.notePaths);
});

test('suggest only a unique chapter note with a matching filename', () => {
  const pdf = 'Books/One_Two.pdf';
  assert.equal(suggestedNote(pdf, ['one two.md']), 'one two.md');
  assert.equal(suggestedNote(pdf, ['one two.md', 'Other/One Two.md']), '');
  assert.equal(suggestedNote(pdf, ['One.md']), '');
});
