'use strict';

const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const test = require('node:test');
const { createBoundedDevLogOutput } = require('./bounded-dev-log-output');

test('bounds a stalled log destination and resumes with an explicit loss notice', async () => {
  const received = [];
  const completions = [];
  const sink = new Writable({
    write(chunk, encoding, done) {
      received.push(chunk.toString());
      completions.push(done);
    },
  });
  const output = createBoundedDevLogOutput(1, { sink, maxBytes: 256 });
  for (let i = 0; i < 1000; i++) output.write('x'.repeat(100));
  assert.ok(sink.writableLength <= 256);
  assert.equal(output.writableLength, 0);
  await new Promise(resolve => setImmediate(resolve));
  while (completions.length) completions.shift()();
  output.write('recovered\n');
  while (completions.length) completions.shift()();
  assert.match(received.join(''), /Skipped 99800 bytes/);
  assert.ok(received.join('').endsWith('recovered\n'));
  output.destroy();
  sink.destroy();
});

test('a closed terminal does not crash the dev server', async () => {
  const sink = new Writable({ write(chunk, encoding, done) { done(new Error('closed')); } });
  const output = createBoundedDevLogOutput(1, { sink });
  output.write('first\n');
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotThrow(() => output.write('later\n'));
  output.destroy();
  sink.destroy();
});
