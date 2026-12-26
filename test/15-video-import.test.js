const test = require('node:test');
const assert = require('node:assert/strict');
const { embedVideo } = require('../src/lib/video-import');

function fixture() {
  const files = new Map();
  const vault = {
    getAbstractFileByPath: path => files.get(path),
    createFolder: async path => files.set(path, { path, children: [] }),
    readBinary: async file => file.bytes,
    async createBinary(path, bytes) {
      assert.ok(!files.has(path));
      const file = { path, bytes, stat: { size: bytes.byteLength }, extension: 'mp4' };
      files.get(path.slice(0, path.lastIndexOf('/'))).children.push(file);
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
  assert.equal(link, '![[Books/Agents/media/Chapter 1.mp4]]');
  assert.equal(files.get(link.slice(3, -2)).bytes, bytes);
  assert.equal(await save(), link);
  assert.equal(files.size, 2);
  const other = bytes.slice(0);
  new Uint8Array(other)[23]++;
  guest.executeJavaScript = async () => other;
  assert.equal(await save(), '![[Books/Agents/media/Chapter 1 2.mp4]]');
  note.basename = 'Chapter 2';
  assert.equal(await save(), '![[Books/Agents/media/Chapter 1 2.mp4]]');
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

test('folder rows keep nested media separate and identify videos', () => {
  const { directChildren, describeFile } = require('../src/lib/folder-items');
  const video = { path: 'Book/media/Chapter 5.mp4' };
  const media = { path: 'Book/media', children: [video] };
  const chapter = { path: 'Book/Chapter 5.md' };
  assert.deepEqual(directChildren({ children: [chapter, media] }), [media, chapter]);
  assert.deepEqual(directChildren(media), [video]);
  assert.deepEqual(describeFile(video.path), { name: 'Chapter 5', icon: 'circle-play', type: 'Video · MP4' });
  assert.deepEqual(describeFile('Book/media/Chant_01.mp3'), { name: 'Chant 01', icon: 'volume-2', type: 'Audio · MP3' });
  assert.equal(describeFile('Book/data.csv').type, 'CSV');
});
