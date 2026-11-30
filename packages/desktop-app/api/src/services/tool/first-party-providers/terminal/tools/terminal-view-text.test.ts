// Run from packages/desktop-app: ../../node_modules/.bin/tsx --test <this file>
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { formatTerminalViewForModel } = require('./terminal-view-text.ts');

const base = {
  windowId: 'terminal-1',
  workingDirectory: '/very/long/session/path',
  status: 'active',
  processStatus: 'idle',
  isProcessRunning: false,
  alternateScreenActive: false,
  terminalTitle: 'allen@mac:~/Projects/monorepo',
  output: 'PASS 9 tests',
  outputTruncatedForChat: false,
  originalOutputLength: 12,
  isDelta: true,
};

test('keeps the facts an agent acts on and the output', () => {
  const text = formatTerminalViewForModel(base, null);
  assert.match(text, /^Terminal terminal-1 · idle \(at prompt\)/);
  assert.match(text, /Title: allen@mac:~\/Projects\/monorepo/);
  assert.match(text, /Output since the last view:\nPASS 9 tests$/);
  assert.ok(!text.includes('eventCount') && !text.includes('timestamp'));
});

test('reports a running command, full-screen apps, hints and trimming', () => {
  const text = formatTerminalViewForModel(
    { ...base, isProcessRunning: true, processStatus: 'running', alternateScreenActive: true,
      outputTruncatedForChat: true, originalOutputLength: 90000 },
    'Terminal is in vim. Press Escape then type :q! to quit without saving, or :wq to save and quit.'
  );
  assert.match(text, /command running · full-screen app/);
  assert.match(text, /Terminal is in vim/);
  assert.match(text, /Output trimmed for chat \(90000 characters in the buffer\)/);
});

test('falls back to the working directory and says when there is no output', () => {
  const text = formatTerminalViewForModel({ ...base, terminalTitle: null, output: '' }, null);
  assert.match(text, /Working directory: \/very\/long\/session\/path/);
  assert.match(text, /No output\.$/);
});

test('is far smaller than the previous pretty-printed state for the same output', () => {
  const state = { sessionId: 's', ...base, executionMode: 'unrestricted', outputSource: 'events',
    bufferEntries: 18, eventCount: 290, timestamp: new Date(0).toISOString() };
  const before = JSON.stringify({ ...state, hint: null }, null, 2).length;
  const after = formatTerminalViewForModel(base, null).length;
  assert.ok(after < before / 2, `${after} vs ${before}`);
});
