const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { captureDate, suggestedName, destination, insertion, saveCapture } = require('../src/lib/capture-save');

test('capture names use the original time and handle multiple clips in a second', () => {
  const date = captureDate('Capture-2026-12-25T22-21-31-456Z-65e1947b.mp4', 0);
  assert.equal(date.toISOString(), '2026-12-25T22:21:31.456Z');
  const stem = suggestedName('Chapter 5 - Planning', new Date(2026,11,25,14,21,31));
  assert.equal(stem, 'Chapter 5 - 2026-12-25 14-21-31');
  assert.equal(suggestedName('Planning', new Date(2026,11,25,14,21,31)), 'Planning - 2026-12-25 14-21-31');
  const used = new Set(['Book/media/' + stem + '.mp4', 'Book/media/' + stem + ' (2).mp4']);
  assert.equal(destination('Book/Five.md', stem, p => used.has(p)).file, stem + ' (3).mp4');
  assert.equal(destination('Five.md', 'Test: clip.mp4', () => false).path, 'media/Test clip.mp4');
  assert.throws(() => destination('Five.md', '../', () => false));
});

test('top placement preserves properties and heading placement preserves sibling sections', () => {
  const source = '---\ntitle: Clip\n---\n# First\nText\n# Second\nMore';
  assert.equal(insertion(source, { type: 'top' }, 'embed').content,
    '---\ntitle: Clip\n---\n\nembed\n\n# First\nText\n# Second\nMore');
  assert.equal(insertion(source, { type: 'heading', start: 3, end: 5, line: '# First' }, 'embed').content,
    '---\ntitle: Clip\n---\n# First\nText\n\nembed\n\n# Second\nMore');
  assert.throws(() => insertion(source, { type: 'cursor', offset: 5 }, 'embed'));
  assert.throws(() => insertion(source, { type: 'heading', start: 3, line: '# Changed' }, 'embed'));
  assert.equal(insertion('a\r\nb', {type:'end'}, 'embed').content, 'a\r\nb\r\n\r\nembed\r\n');
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shakthi-capture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'clip.mp4');
  fs.writeFileSync(source, 'recording');
  fs.mkdirSync(path.join(root,'media'));
  const note = { path: 'A.md' };
  const vault = {
    adapter: { getBasePath: () => root },
    getAbstractFileByPath: p => p === 'A.md' ? note : p === 'media' ? {} : null,
    process: async (file, edit) => { file.text = edit(file.text || 'Body'); },
    create: async (p, text) => fs.writeFileSync(path.join(root,p), text, { flag:'wx' }),
  };
  const app = { vault, workspace: { getLeavesOfType: () => [] } };
  const opts = { app, source, note, notePath: note.path, position: {type:'end'}, name:'Clip', check() {} };
  return { root, vault, opts, note };
}

test('concurrent saves never overwrite each other or a pre-existing recording', async t => {
  const { root, opts } = fixture(t);
  fs.writeFileSync(path.join(root,'media/Clip.mp4'), 'original');
  const results = await Promise.all([saveCapture(opts), saveCapture(opts)]);
  assert.deepEqual(results.map(r=>r.file).sort(), ['Clip (2).mp4','Clip (3).mp4']);
  assert.equal(fs.readFileSync(path.join(root,'media/Clip.mp4'),'utf8'),'original');
});

test('new note contains the embed, failed writes preserve the staging clip and clean up media', async t => {
  const { root, opts, vault } = fixture(t);
  await saveCapture({...opts,note:null,notePath:'New.md'});
  assert.equal(fs.readFileSync(path.join(root,'New.md'),'utf8'),'# New\n\n![[media/Clip.mp4]]\n');
  vault.process = async () => { throw Error('write failed'); };
  await assert.rejects(saveCapture(opts), /write failed/);
  assert.deepEqual(fs.readdirSync(path.join(root,'media')),['Clip.mp4']);
  assert.equal(fs.readFileSync(opts.source,'utf8'),'recording');
});

test('stale cursor and renamed note refuse the write', async t => {
  const { opts, note, root } = fixture(t);
  const view = { file: note, getMode: ()=>'source', editor:{getValue:()=> 'changed'} };
  opts.app.workspace.getLeavesOfType = ()=>[{view}];
  await assert.rejects(saveCapture({...opts,position:{type:'cursor',view,snapshot:'old',offset:0}}),/editor changed/);
  opts.app.vault.getAbstractFileByPath = ()=>null;
  await assert.rejects(saveCapture(opts), /destination note moved/);
  assert.deepEqual(fs.readdirSync(path.join(root,'media')),[]);
});

test('retry after interrupted copy or note flush publishes one clip and one embed', async t => {
  const {root, vault, opts, note} = fixture(t);
  opts.journal = true;
  vault.read = async file => file.text || 'Body';
  const processNote = vault.process;
  vault.process = async () => { throw Error('interrupted before edit'); };
  await assert.rejects(saveCapture(opts), /interrupted/);
  vault.process = async (...args) => { await processNote(...args); throw Error('interrupted after edit'); };
  await assert.rejects(saveCapture(opts), /after edit/);
  vault.process = processNote;
  await saveCapture(opts);
  assert.deepEqual(fs.readdirSync(path.join(root,'media')), ['Clip.mp4']);
  assert.equal(note.text, 'Body\n\n![[media/Clip.mp4]]\n');
  fs.writeFileSync(path.join(root,'media/Clip.mp4'), 'different');
  await assert.rejects(saveCapture(opts), /verified/);
  assert.equal(fs.readFileSync(opts.source,'utf8'), 'recording');
});

test('recovery skips completed files, symlinks and unrelated clips', async t => {
  const {root} = fixture(t);
  const { recover, requireSpace } = require('../src/lib/capture-recovery');
  const file = path.join(root,'Capture-01.mp4');
  fs.writeFileSync(file + '.partial.mp4','partial');
  fs.writeFileSync(file + '.other.mp4','complete');
  fs.symlinkSync(file + '.partial.mp4',file + '.link.mp4.partial.mp4');
  const calls = [];
  const result = await recover(root,'helper', async (_,args) => calls.push(args));
  assert.deepEqual(calls,[['recover',file]]);
  assert.equal(result.recovered,1);
  await assert.rejects(requireSpace(root,10,async()=>({bsize:4096,bavail:1})),/Free more/);
});
