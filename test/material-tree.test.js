const test = require('node:test');
const assert = require('node:assert/strict');
const { materialTree } = require('../src/lib/material-tree');
const item = (path, children) => ({ path, name: path.split('/').pop(), children });
const math = item('Course/Math', [item('Course/Math/Regression.md'), item('Course/Math/Old.md'), item('Course/Math/data.csv')]);
const vault = { children: [item('A.pdf'), item('Course', [math]), item('Map.canvas')] };
const tree = query => materialTree(vault, { folders: ['Course'], files: ['Course/Math/Old.md'] },
  file => file.children ? 'folders' : 'files', query);
test('added folders remain navigable, existing files and unsupported files are omitted', () => {
  const nodes = tree('');
  assert.deepEqual(nodes.map(n => n.file.name), ['Course', 'A.pdf', 'Map.canvas']);
  assert.equal(nodes[0].added, true);
  assert.deepEqual(nodes[0].children[0].children.map(n => n.file.name), ['Regression.md']);
});
test('search preserves ancestors and matches words across the path', () => {
  const nodes = tree('REG math');
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].children[0].file, math);
  assert.deepEqual(tree('missing'), []);
});
test('local video and audio files are included in the material picker tree', () => {
  const mediaVault = { children: [item('Lecture.mp4'), item('Chant.mp3'), item('Archive.zip')] };
  const nodes = materialTree(mediaVault, {}, () => 'files', '');
  assert.deepEqual(nodes.map(n => n.file.name), ['Chant.mp3', 'Lecture.mp4']);
});
