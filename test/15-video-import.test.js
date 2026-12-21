const test = require('node:test');
const assert = require('node:assert/strict');
const { embedVideo } = require('../src/lib/video-import');

function fixture() {
  const files = new Map();
  const vault = {
    getAbstractFileByPath: path => files.get(path),
    createFolder: async path => files.set(path, { path }),
    async createBinary(path, bytes) {
      assert.ok(!files.has(path));
      const file = { path, bytes };
      files.set(path, file);
      return file;
    },
  };
  const fileManager = { generateMarkdownLink: file => `![[${file.path}]]` };
  const note = { path: 'Books/Agents/Chapter 1.md', basename: 'Chapter 1' };
  const bytes = Uint8Array.from(Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex')).buffer;
  return { app: { vault, fileManager }, files, note, bytes };
}

test('save a local video by the study note and reuse identical bytes', async () => {
  const { app, files, note, bytes } = fixture();
  const guest = { executeJavaScript: async () => bytes };
  const save = () => embedVideo(app, note, { guest, selection: 1 }, () => {}, () => {}, assert.fail);
  const link = await save();
  assert.match(link, /^!\[\[Books\/Agents\/media\/video-[a-f0-9]{20}\.mp4\]\]$/);
  assert.equal(files.get(link.slice(3, -2)).bytes, bytes);
  assert.equal(await save(), link);
  assert.equal(files.size, 2);
});

test('a stream or login page never becomes a video; local import handles cancel and vault root', async () => {
  const { app, files, note, bytes } = fixture();
  note.path = 'Study.md';
  const guest = { executeJavaScript: async () => new TextEncoder().encode('<html>Sign in</html>').buffer };
  const save = pick => embedVideo(app, note, { guest, selection: 2 }, () => {}, () => {}, pick);
  assert.equal(await save(() => null), null);
  await assert.rejects(save(() => ({ size: 200 * 1024 * 1024 })), /128 MB/);
  assert.equal(files.size, 0);
  assert.match(await save(() => ({ size: bytes.byteLength, arrayBuffer: async () => bytes })), /^!\[\[media\//);
});

test('a changed destination prevents video creation', async () => {
  const { app, files, note, bytes } = fixture();
  await assert.rejects(embedVideo(app, note, { guest: { executeJavaScript: async () => bytes }, selection: 3 },
    () => { throw Error('destination changed'); }, () => {}), /destination changed/);
  assert.equal(files.size, 0);
});
