const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { elapsed, runCapture, ensureRecorder } = require('../src/lib/screen-capture');

function fixture() {
  const child = new EventEmitter();
  const states = [], results = [], signals = [];
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = signal => { signals.push(signal); return true; };
  const session = runCapture('/vault with spaces/capture.mp4', value => states.push(value),
    value => results.push(value), (executable, args) => {
      assert.deepEqual(args, ['select', '0', '/vault with spaces/capture.mp4']);
      return child;
    });
  return { child, states, results, signals, session };
}

test('header timer begins with the native start message and Stop finalizes only once', () => {
  const { child, states, results, signals, session } = fixture();
  child.stdout.write('Record');
  session.stop();
  assert.deepEqual(signals, []);
  child.stdout.write('ing 640 360\n');
  session.stop();
  session.stop();
  assert.deepEqual(states, ['recording', 'saving']);
  assert.deepEqual(signals, ['SIGINT']);
  assert.equal(results.length, 0);
  child.emit('close', 0);
  assert.equal(results[0].error, '');
  assert.equal(elapsed(3601), '60:01');
});

test('unload cancels selection but preserves an active recording', () => {
  for (const live of [true, false]) {
    const { child, signals, session } = fixture();
    if (live) child.stdout.write('Recording 640 360\n');
    session.dispose();
    assert.deepEqual(signals, [live ? 'SIGINT' : 'SIGTERM']);
  }
});

test('cancel, missing helper, permission denial and source closure remain distinct', () => {
  const a = fixture();
  a.child.stdout.write('Cancelled\n');
  a.child.emit('close', 0);
  assert.equal(a.results[0].cancelled, true);
  const b = fixture();
  b.child.emit('error', { code: 'ENOENT' });
  b.child.emit('close', -2);
  assert.match(b.results[0].error, /missing/);
  const c = fixture();
  c.child.stderr.write('Allow Screen & System Audio Recording\n');
  c.child.emit('close', 1);
  assert.match(c.results[0].error, /Allow Screen/);
  const d = fixture();
  d.child.stderr.write('Source closed. Saving recording.\n');
  d.child.emit('close', 0);
  assert.match(d.results[0].warning, /Source closed/);
  assert.equal(d.results[0].error, '');
});

test('ensureRecorder extracts bundled recorder and companion assets when missing or outdated', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shakthi-rec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, 'recorder');
  const binary = Buffer.from('#!/bin/sh\necho 2\n');
  const sha256 = crypto.createHash('sha256').update(binary).digest('hex');
  const compress = buf => zlib.brotliCompressSync(buf).toString('base64');
  const bundle = {
    sha256,
    files: {
      recorder: compress(binary),
      'icons/mic.svg': compress(Buffer.from('<svg/>')),
      'theme/PlusJakartaSans-Latin.woff2': compress(Buffer.from('font-bytes')),
    },
  };
  assert.equal(ensureRecorder(target, () => bundle), true);
  assert.deepEqual(fs.readFileSync(target), binary);
  assert.equal(fs.statSync(target).mode & 0o111, 0o111);
  assert.equal(fs.readFileSync(path.join(dir, 'icons/mic.svg'), 'utf8'), '<svg/>');
  assert.equal(fs.readFileSync(path.join(dir, 'theme/PlusJakartaSans-Latin.woff2'), 'utf8'), 'font-bytes');

  fs.writeFileSync(target, 'stale');
  assert.equal(ensureRecorder(target, () => bundle), true);
  assert.deepEqual(fs.readFileSync(target), binary);
});
