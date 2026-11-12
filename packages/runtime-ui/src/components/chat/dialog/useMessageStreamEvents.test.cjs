const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const source = fs.readFileSync(require.resolve('./useMessageStreamEvents.ts'), 'utf8');
const compiled = transformSync(source, { loader: 'ts', format: 'cjs' }).code;

test('completed assistant message retires queued streaming text before deferred React updates', () => {
  const timers = new Map();
  let nextTimer = 0;
  const loaded = { exports: {} };
  vm.runInNewContext(compiled, {
    module: loaded, exports: loaded.exports,
    require: name => name === 'react' ? { useCallback: fn => fn }
      : name.includes('dedupeSessionMessages') ? { isSameSessionMessage: (a, b) => a.id === b.id }
      : name.includes('chatDialogStateHistory') ? { ensureDate: value => new Date(value), insertSessionEventByTimestamp: (events, event) => [...events, event] }
      : { stripSystemPromptPrefix: text => text },
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: id => timers.delete(id), Date,
  });
  const buffer = { current: '' }, throttle = { current: null };
  const events = { current: { chat: [] } };
  const paints = [], deferred = [];
  const { handleMessageStreamEvent } = loaded.exports.useMessageStreamEvents({
    hiddenUntilUserMessageRef: { current: {} }, sessionEventsRef: events,
    clearSlowTextFillers() {}, streamingBufferRef: buffer,
    isSyntheticFillerOutput: () => false, syntheticFillerTextRef: { current: null },
    setStreamingOutput: text => paints.push(text), streamingThrottleRef: throttle,
    updateToolExecutionRecord() {}, updateStreamingOutput: fn => deferred.push(fn),
    rebuildConversationFromEvents() {},
  });
  handleMessageStreamEvent({ type: 'text_delta', delta: 'Completed answer' }, 'chat');
  assert.equal(timers.size, 1);
  handleMessageStreamEvent({ type: 'message_added', message: {
    id: 'answer', role: 'assistant', content: 'Completed answer', timestamp: '2026-11-12T06:57:02.851Z',
  } }, 'chat');
  // Run timers before React processes its pending state updater.
  for (const fn of timers.values()) fn();
  assert.equal(events.current.chat.length, 1);
  assert.equal(paints.length, 0, 'completed text must not be painted as a second streaming row');
  assert.equal(buffer.current, '');
  assert.equal(throttle.current, null);
  assert.equal(deferred.length, 1);
  // A subsequent item can still stream normally.
  handleMessageStreamEvent({ type: 'text_delta', delta: 'Next item' }, 'chat');
  for (const fn of timers.values()) fn();
  assert.deepEqual(paints, ['Next item']);
});
