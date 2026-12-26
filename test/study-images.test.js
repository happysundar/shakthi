const test = require('node:test');
const assert = require('node:assert/strict');
const { saveStudyImage, localImage, extension } = require('../src/lib/study-images');

test('recognize standalone local images without swallowing mixed notes or remote links', () => {
  assert.deepEqual(localImage('![24](file:///Applications/A%20B/icon.png) '),
    { label: '24', path: '/Applications/A B/icon.png' });
  assert.equal(localImage('![24](https://example.com/icon.png)'), null);
  assert.equal(localImage('See ![](file:///tmp/a.png)'), null);
  assert.equal(localImage('![](file:///tmp/a.md)'), null);
  assert.throws(() => extension(Buffer.from('<html>')));
});

test('study images share one file in the sibling media folder per book', async () => {
  const files = new Map();
  const vault = {
    adapter: { exists: async path => files.has(path) },
    createFolder: async path => files.set(path, null),
    createBinary: async (path, data) => files.set(path, Buffer.from(data)),
  };
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const save = path => saveStudyImage(vault, {path}, bytes, extension(bytes));
  const image = await save('Book/Chapter.md');
  assert.match(image, /^Book\/media\/image-\w+\.png$/);
  assert.deepEqual(files.get(image), bytes);
  assert.equal(await save('Book/Another.md'), image);
  assert.equal(files.size, 2);
  assert.match(await save('Study.md'), /^media\//);
});
