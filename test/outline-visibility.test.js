const test = require('node:test');
const assert = require('node:assert/strict');
const { visibleOutline, setHidden } = require('../src/lib/outline-tree');
const web = (url, children = []) => ({ url, title:url, children });

test('bulk hide follows reading order through collapsed sections and keeps ancestors', () => {
  const roots = [web('preface',[web('credits')]), web('part',[web('intro'),web('one'),web('two')])];
  const {tree,before} = visibleOutline(roots,'book');
  const ids = before(tree[1].children[1]);
  assert.deepEqual(ids,['preface','credits','intro']);
  const rows = visibleOutline(structuredClone(roots),'book',ids).tree;
  assert.deepEqual(rows.map(r=>r.id), ['part']);
  assert.deepEqual(rows[0].children.map(r=>r.id), ['one','two']);
  assert.deepEqual(visibleOutline(roots,'book',['preface']).tree.map(r=>r.id), ['credits','part']);
});

test('PDF duplicates retain identities and empty headings disappear', () => {
  const page = {page:1,title:'Title',children:[]};
  const roots = [{title:'Front',children:[page,{...page}]}];
  const [first,second] = visibleOutline(roots,'pdf').tree[0].children;
  assert.equal(visibleOutline(roots,'pdf',[first.id]).tree[0].children[0].id,second.id);
  assert.deepEqual(visibleOutline(roots,'pdf',[first.id,second.id]).tree,[]);
});

test('restore affects one book, keeps progress and rolls back failed saves', async () => {
  const room = {chapterStatus:{preface:{visited:true}}};
  const explorer = {plugin:{store:{save:async()=>{}}},refresh(){}};
  await setHidden(explorer,room,'a',['preface']);
  await setHidden(explorer,room,'b',['credits']);
  await setHidden(explorer,room,'a',[]);
  assert.deepEqual(room.hiddenOutlineEntries,{b:['credits']});
  assert.equal(room.chapterStatus.preface.visited,true);
  explorer.plugin.store.save = async()=>{throw Error('disk');};
  await assert.rejects(setHidden(explorer,room,'b',[]),/disk/);
  assert.deepEqual(room.hiddenOutlineEntries,{b:['credits']});
});
