const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const loaded = { exports: {} };
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, 'dedupeSessionMessages.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, { module: loaded, exports: loaded.exports, Date, Map });
const { dedupeSessionMessages, isSameSessionMessage } = loaded.exports;
const message = (overrides = {}) => ({
  role: 'assistant', content: 'The check passed.', timestamp: new Date('2026-11-10T15:32:40.315Z'),
  messageType: 'message', ...overrides,
});
const merge = (existing, incoming) => ({ ...existing, ...incoming, id: incoming.id || existing.id });

test('batch hydration reconciles the exact legacy occurrence like live delivery', () => {
  const legacy = message();
  const persisted = message({ id: 'canonical-answer', metadata: { messageId: 'canonical-answer' } });
  assert.equal(isSameSessionMessage(legacy, persisted), true);
  const rows = dedupeSessionMessages([legacy, persisted, { ...legacy }], merge);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'canonical-answer');
});

test('stable event identity retains streaming replacement and final text in one row', () => {
  const rows = dedupeSessionMessages([
    message({ id: 'answer', content: 'The check' }),
    message({ id: 'answer', content: 'The check passed.', finalized: true }),
  ], merge);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, 'The check passed.');
  assert.equal(rows[0].finalized, true);
});

test('identical content in distinct provider items or later turns remains separate', () => {
  const first = message({ id: 'commentary' });
  const final = message({ id: 'final', metadata: { fromProviderFinalAnswer: true } });
  const later = message({ timestamp: new Date('2026-11-10T15:34:00Z') });
  assert.equal(dedupeSessionMessages([first, final, later], merge).length, 3);
  assert.equal(dedupeSessionMessages([message(), first, final], merge).length, 2);
});

test('exact legacy replay does not merge different authors, roles or reasoning', () => {
  const base = message();
  assert.equal(dedupeSessionMessages([base, { ...base }], merge).length, 1);
  assert.equal(dedupeSessionMessages([
    message({ metadata: { author: { id: 'a' } } }),
    message({ metadata: { author: { id: 'b' } } }),
    message({ role: 'user' }), message({ messageType: 'thought' }),
  ], merge).length, 4);
});

test('identity collisions across roles do not swallow legitimate messages', () => {
  assert.equal(dedupeSessionMessages([
    message({ id: 'shared' }), message({ id: 'shared', role: 'user' }),
  ], merge).length, 2);
});

test('identity aliases still reconcile transitive optimistic and persisted receipts', () => {
  const rows = dedupeSessionMessages([
    message({ role: 'user', clientMessageId: 'send-1' }),
    message({ role: 'user', id: 'stored', metadata: { clientMessageId: 'send-1' } }),
    message({ role: 'user', id: 'stored' }),
  ], merge);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'stored');
});



test('provider identity reconciles live and saved receipts with different timestamps', () => {
  const metadata = { providerThreadId: 'thread', providerTurnId: 'turn', providerItemId: 'item' };
  const live = message({ id: 'live-receipt', metadata });
  const saved = message({ id: 'item', timestamp: new Date('2026-11-10T15:32:53Z'),
    metadata: { nativeThreadId: 'thread', nativeTurnId: 'turn', nativeItemId: 'item' } });
  assert.equal(isSameSessionMessage(live, saved), true);
  const rows = dedupeSessionMessages([live, saved], merge);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'item');
  assert.equal(dedupeSessionMessages([
    live,
    message({ id: 'later', metadata: { ...metadata, providerTurnId: 'later-turn' } }),
    message({ id: 'other-thread', metadata: { ...metadata, providerThreadId: 'other-thread' } }),
    message({ id: 'other-item', metadata: { ...metadata, providerItemId: 'other-item' } }),
  ], merge).length, 4);
});
