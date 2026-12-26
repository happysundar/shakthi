const { test } = require('node:test');
const assert = require('node:assert/strict');
const { playlistId, importCourse, refreshCourse, createLectureNote } = require('../src/lib/course');
const { outlineFor } = require('../src/lib/outline');
const url = 'https://www.youtube.com/playlist?list=PLtest';
const feed = (...pairs) => async () => ({ id: 'PLtest', title: 'ML: 101',
  entries: pairs.map(([id, title]) => ({ id, title })) });
function fixture() {
  const room = { websites: [] };
  const files = new Map();
  const vault = {
    getAbstractFileByPath: path => files.get(path),
    createFolder: path => files.set(path, { path }),
    create(path, text) {
      assert.ok(!files.has(path));
      files.set(path, { path, text });
      return files.get(path);
    },
    read: file => file.text,
    trash: file => files.delete(file.path),
    process(file, update) { file.text = update(file.text); },
  };
  const plugin = { app: { vault }, getActiveClassroom: () => room, explorer: { refresh() {} },
    store: { getClassroom: () => room, save() {} },
    layout: { enqueue: fn => fn(), openNoteOrCanvasInLeftPane: path => path } };
  const load = () => importCourse(plugin, room, url, '', 'shakthi', feed(['a', 'A'], ['b', 'B']));
  return { room, plugin, files, load };
}

test('playlist recognition excludes standalone videos and lookalike hosts', () => {
  assert.equal(playlistId(url), 'PLtest');
  assert.equal(playlistId('https://youtu.be/abc'), null);
  assert.equal(playlistId('https://www.youtube.com.fake/playlist?list=x'), null);
  assert.equal(playlistId('https://www.youtube.com/watch?v=x&list=abc'), 'abc');
});

test('only Index.md exists at import, with all lectures in playlist order', async () => {
  const { files, load } = fixture();
  const site = await load();
  assert.equal(outlineFor(site).length, 2);
  assert.deepEqual([...files.keys()].filter(k => k.endsWith('.md')), ['Courses/ML 101/Index.md']);
  assert.match(files.get('Courses/ML 101/Index.md').text, /\[A\].*watch\?v=a.*\n- \[B\].*watch\?v=b/);
  await assert.rejects(load, /already imported/);
});

test('refresh preserves notes, user text, renamed lectures and removed entries', async () => {
  const { plugin, room, load, files } = fixture();
  const site = await load();
  const index = files.get(site.course.folder + '/Index.md');
  index.text += '\nMy own text.';
  const note = await createLectureNote(plugin, room, site, site.course.items[0]);
  assert.equal(await createLectureNote(plugin, room, site, site.course.items[0]), note);
  await refreshCourse(plugin, room, site, feed(['c', 'A'], ['a', 'New title']));
  assert.equal(site.course.items[1].note, note);
  assert.equal(site.course.items[2].unavailable, true);
  assert.match(index.text, /New title.*Note/);
  assert.ok(index.text.endsWith('My own text.'));
  const second = await createLectureNote(plugin, room, site, site.course.items[0]);
  assert.notEqual(second, note);
  assert.equal(files.size, 7);
  assert.equal(note, site.course.folder + '/A/Notes.md');
  assert.equal(second, site.course.folder + '/A 2/Notes.md');
  assert.match(files.get(note).text, /\(\.\.\/Index.md\)/);
});

test('edited syllabus and failed reads never erase user text or remove entries', async () => {
  const { plugin, room, load, files } = fixture();
  const site = await load();
  const index = files.get(site.course.folder + '/Index.md');
  index.text = index.text.replace('[A]', '[Personal]');
  await assert.rejects(refreshCourse(plugin, room, site, feed(['c', 'C'])), /edited/);
  await assert.rejects(refreshCourse(plugin, room, site, feed()), /incomplete/);
  assert.match(index.text, /Personal/);
  assert.equal(site.course.items[0].title, 'A');
});

test('book outlines preserve chapter paths and existing order', () => {
  const files = [{ basename: 'Intro', path: 'Math/Intro.md' }];
  assert.equal(outlineFor({ files })[0].note, files[0].path);
});

test('save failures restore the previous outline and index, and discard only the untouched draft', async () => {
  const { files, plugin, room, load } = fixture();
  const site = await load();
  const index = files.get(site.course.folder + '/Index.md');
  const text = index.text;
  const before = site.course;
  plugin.store.save = async () => { throw Error('save failed'); };
  await assert.rejects(refreshCourse(plugin, room, site, feed(['d', 'D'])), /save failed/);
  assert.equal(site.course, before);
  assert.equal(index.text, text);
  await assert.rejects(createLectureNote(plugin, room, site, site.course.items[0]), /save failed/);
  assert.equal(site.course, before);
  assert.equal(index.text, text);
  assert.equal(files.size, 3);
});

test('identical lecture titles and reserved index names get separate files', async () => {
  const { files, plugin, room, load } = fixture();
  const site = await load();
  await refreshCourse(plugin, room, site, feed(['a', 'Index'], ['b', 'Index']));
  const first = await createLectureNote(plugin, room, site, site.course.items[0]);
  const second = await createLectureNote(plugin, room, site, site.course.items[1]);
  assert.notEqual(first, second);
  assert.match(files.get(site.course.folder + '/Index.md').text, /## Lectures/);
});

test('a preexisting course folder is never repurposed or overwritten', async () => {
  const { files, load } = fixture();
  files.set('Courses/ML 101', { path: 'Courses/ML 101' });
  const site = await load();
  assert.equal(site.course.folder, 'Courses/ML 101 2');
});

const { courseraSlug, parseSyllabus, matchNotes } = require('../src/lib/coursera');
const courseUrl = 'https://www.coursera.org/learn/ml';
function syllabus() {
  const state = {
    course: { __typename: 'DescriptionPage_CoursePage', name: 'Machine learning', slug: 'ml',
      material: { weeks: [{ __ref: 'week' }] } },
    week: { id: 'w1', name: 'Week 1', lectures: [{ __ref: 'a' }, { __ref: 'b' }] },
    a: { id: 'one', name: 'First', typeName: 'LECTURE', slug: 'first' },
    b: { id: 'two', name: 'Second', typeName: 'LECTURE', slug: 'second' },
  };
  return '<script>window.__APOLLO_STATE__ = ' + JSON.stringify(state) + ';</script>';
}

test('Coursera canonicalizes week and lecture URLs and imports one index grouped by module', async () => {
  const { plugin, room, files } = fixture();
  assert.equal(courseraSlug(courseUrl + '/home/week/2'), 'ml');
  assert.equal(courseraSlug('https://coursera.org.fake/learn/ml'), null);
  const site = await importCourse(plugin, room, courseUrl + '/lecture/one/first', '', 'shakthi',
    slug => parseSyllabus(syllabus(), slug));
  assert.equal(site.url, courseUrl);
  const text = files.get(site.course.folder + '/Index.md').text;
  assert.equal(text.match(/### Week 1/g).length, 1);
  assert.ok(text.includes(courseUrl + '/lecture/one/first'));
  assert.equal(site.course.items.length, 2);
  assert.equal(site.course.items[1].id, 'coursera:ml:two');
});

test('Coursera rejects partial responses, wrong course, and missing modules', () => {
  assert.throws(() => parseSyllabus('<html>Login</html>', 'ml'), /complete/);
  assert.throws(() => parseSyllabus(syllabus(), 'other'), /complete/);
  assert.throws(() => parseSyllabus(syllabus().replace('"__ref":"b"', '"__ref":"missing"'), 'ml'), /complete/);
  assert.throws(() => parseSyllabus(syllabus(), 'ml', [{ moduleId: 'w2', id: 'old' }]), /module disappeared/);
});

test('link notes by lecture ID even if renamed, skipping ambiguous and unrelated files', async () => {
  const items = parseSyllabus(syllabus(), 'ml').items;
  const docs = [
    ['Old/First.md', courseUrl + '/lecture/one/renamed'],
    ['Other/First.md', items[0].url],
    ['Old/Index.md', items[0].url],
    ['Old/Second.md', items[1].url],
    ['Old/Copy.md', items[1].url],
    ['Old/Overview.md', items.map(item => item.url).join(' ')],
  ];
  const vault = { getMarkdownFiles: () => docs.map(([path, text]) => ({ path, text })), cachedRead: file => file.text };
  const linked = await matchNotes(vault, 'Old', items);
  assert.equal(linked[0].note, 'Old/First.md');
  assert.equal(linked[1].note, undefined);
  assert.equal(items[0].note, undefined);
});

test('rename and reorder preserve notes and custom order across refresh and failed saves', async () => {
  const { editCourse } = require('../src/lib/course');
  const { plugin, room, files, load } = fixture();
  const site = await load();
  const folder = site.course.folder;
  const index = files.get(folder + '/Index.md');
  await createLectureNote(plugin, room, site, site.course.items[0]);
  const note = site.course.items[0].note;
  await editCourse(plugin, room, site, { original: site.title, title: 'Stanford' });
  assert.ok(index.text.startsWith('# Stanford\n'));
  const original = site.course.items.map(item => item.id);
  await editCourse(plugin, room, site, { original, order: [...original].reverse() });
  await refreshCourse(plugin, room, site, feed(['c', 'New'], ['a', 'A'], ['b', 'B']));
  assert.deepEqual(site.course.items.map(item => item.title), ['B', 'A', 'New']);
  assert.equal(site.course.items[1].note, note);
  assert.equal(site.course.folder, folder);
  assert.ok(index.text.indexOf('[B]') < index.text.indexOf('[A]'));
  const saved = index.text;
  plugin.store.save = async () => { throw Error('Disk full'); };
  await assert.rejects(editCourse(plugin, room, site, { original: 'Stanford', title: 'Other' }), /Disk full/);
  assert.equal(site.title, 'Stanford');
  assert.equal(index.text, saved);
});

test('course resources link classroom material, mirror Index.md, and survive refresh', async () => {
  const { sourceInfo } = require('../src/lib/book-notes');
  const { addMaterial, refreshCourse } = require('../src/lib/course');
  const { plugin, room, load, files } = fixture();
  room.pdfPaths = ['CS329Z-Textbook.pdf'];
  const site = await load();
  const ref = sourceInfo('CS329Z-Textbook.pdf').key;
  await addMaterial(plugin, room, site, null, 'Reading', 'Agent textbook', '', null, ref);
  assert.equal(site.course.resources[0].ref, ref);
  assert.ok(!files.has(site.course.folder + '/Course materials/Reading/Agent textbook.md'));
  const index = files.get(site.course.folder + '/Index.md').text;
  assert.match(index, /## Resources[\s\S]*Agent textbook[\s\S]*<!-- \/shakthi-resources -->/);
  await addMaterial(plugin, room, site, null, 'Notes', 'Course repo', 'https://github.com/cs329z');
  assert.match(files.get(site.course.folder + '/Index.md').text, /github\.com\/cs329z/);
  await refreshCourse(plugin, room, site, feed(['a', 'A'], ['b', 'B']));
  assert.equal(site.course.resources.length, 2);
  assert.equal(site.course.resources[0].ref, ref);
});

test('lecture and shared materials stay separate through refresh, rename and note creation', async () => {
  const { addMaterial } = require('../src/lib/course');
  const { plugin, room, load, files } = fixture();
  const site = await load();
  const root = site.course.folder;
  const shared = await addMaterial(plugin, room, site, null, 'Reading', 'Syllabus', 'https://example.org');
  assert.equal(shared, root + '/Course materials/Reading/Syllabus.md');
  assert.match(files.get(shared).text, /https:\/\/example.org/);
  const hw = await addMaterial(plugin, room, site, site.course.items[0], 'Homework', 'Task', '');
  assert.equal(hw, root + '/A/Homework/Task.md');
  const vault = plugin.app.vault;
  vault.copy = (source, path) => vault.create(path, source.text);
  const slides = await addMaterial(plugin, room, site, site.course.items[0], 'Slides', 'Week one', '',
    { extension: 'pdf', text: 'PDF' });
  assert.equal(slides, root + '/A/Slides/Week one.pdf');
  await refreshCourse(plugin, room, site, feed(['b', 'B'], ['a', 'Changed title']));
  assert.equal(site.course.resources[0].path, shared);
  assert.deepEqual(site.course.items[1].resources.map(r => r.path), [hw, slides]);
  assert.equal(await createLectureNote(plugin, room, site, site.course.items[1]), root + '/A/Notes.md');
  assert.equal(site.course.items[0].resources, undefined);
});

test('linkLectureNote links and unlinks an existing Markdown file and updates Index.md', async () => {
  const { linkLectureNote } = require('../src/lib/course');
  const { plugin, room, load, files } = fixture();
  const site = await load();
  files.set('Topic Notes/My Lecture Note.md', { path: 'Topic Notes/My Lecture Note.md', text: '# Custom' });
  await linkLectureNote(plugin, room, site, site.course.items[0], 'Topic Notes/My Lecture Note.md');
  assert.equal(site.course.items[0].note, 'Topic Notes/My Lecture Note.md');
  assert.match(files.get(site.course.folder + '/Index.md').text, /My%20Lecture%20Note\.md/);
  await linkLectureNote(plugin, room, site, site.course.items[0], null);
  assert.equal(site.course.items[0].note, undefined);
  assert.doesNotMatch(files.get(site.course.folder + '/Index.md').text, /My%20Lecture%20Note\.md/);
});

test('splitCourseLectures moves selected lectures to a new or existing course and refresh respects removedIds', async () => {
  const { splitCourseLectures } = require('../src/lib/course');
  const { plugin, room, files } = fixture();
  const site = await importCourse(plugin, room, url, 'Sahasranama Part 1', 'shakthi',
    feed(['v1', 'Intro 1'], ['v2', 'Intro 2'], ['v3', 'Names 1-10']));
  site.lectures = { 'youtube:v1': { override: true } };
  const secondCourse = await splitCourseLectures(plugin, room, site, ['youtube:v1', 'youtube:v2'], 'Sahasranama Intro');
  assert.equal(room.websites.length, 2);
  assert.deepEqual(site.course.items.map(i => i.id), ['youtube:v3']);
  assert.deepEqual(secondCourse.course.items.map(i => i.id), ['youtube:v1', 'youtube:v2']);
  assert.equal(secondCourse.lectures['youtube:v1'].override, true);
  assert.doesNotMatch(files.get(site.course.folder + '/Index.md').text, /Intro 1/);
  assert.match(files.get(secondCourse.course.folder + '/Index.md').text, /Intro 1/);

  await refreshCourse(plugin, room, site, feed(['v1', 'Intro 1'], ['v2', 'Intro 2'], ['v3', 'Names 1-10']));
  assert.deepEqual(site.course.items.map(i => i.id), ['youtube:v3']);
});
