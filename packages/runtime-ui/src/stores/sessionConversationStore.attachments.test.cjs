const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

// Exercise the real store transformations without mounting the app or its transports.
const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const loaded = { exports: {} };
  modules.set(file, loaded);
  const localRequire = name => {
    if (name === './remoteScopeStore') return { useRemoteScopeStore: { getState: () => ({ enabled: false }), subscribe: () => () => {} } };
    if (name === './webChatDockStore') return { useWebChatDockStore: { getState: () => ({ entries: [] }) } };
    if (name === '../utils/recentChatSnapshotCache') return { persistRecentChatSnapshots() {} };
    if (name.startsWith('.')) return load(path.resolve(path.dirname(file), `${name}.ts`));
    return require(name);
  };
  vm.runInNewContext(transformSync(fs.readFileSync(file, 'utf8'), {
    loader: 'ts', format: 'cjs',
  }).code, { module: loaded, exports: loaded.exports, require: localRequire, Date, Map, Set, console, setTimeout, clearTimeout });
  return loaded.exports;
}
const { mergeConversationPreservingLocalState: merge, areConversationsEquivalent: equivalent } =
  load(path.join(__dirname, 'sessionConversationStore.ts'));
const time = new Date('2026-11-11T12:00:00Z');
const image = { name: 'photo.png', mimeType: 'image/png', sessionAssetUri: '/session-assets/employee/chat/photo.png' };
const message = extra => ({ role: 'user', content: 'Keep this photo', timestamp: time, ...extra });
const conversation = messages => ({
  id: 'chat', employeeId: 'employee', agentName: 'Test', title: 'Attachments', sessionPath: '',
  startTime: time, lastActivity: time, messages, toolExecutions: [], sessionContext: {},
});

test('send receipt hydration preserves an optimistic image across sparse updates', () => {
  const sent = conversation([message({ clientMessageId: 'send', status: 'queued', attachments: [image] })]);
  const receipt = conversation([message({ id: 'persisted', clientMessageId: 'send', status: 'sent' })]);
  const updated = merge(sent, receipt);
  assert.equal(updated.messages.length, 1);
  assert.equal(updated.messages[0].status, 'sent');
  assert.equal(updated.messages[0].attachments?.[0]?.sessionAssetUri, image.sessionAssetUri);
  const reconnected = merge(updated, receipt);
  assert.equal(reconnected.messages[0].attachments?.[0]?.sessionAssetUri, image.sessionAssetUri);
});

test('canonical attachment metadata replaces the temporary preview even with unchanged text', () => {
  const cached = conversation([message({ id: 'persisted', attachments: [{ name: 'photo.png', url: 'blob:temporary' }] })]);
  const hydrated = conversation([message({ id: 'persisted', attachments: [image] })]);
  const updated = merge(cached, hydrated);
  assert.equal(updated.messages[0].attachments?.[0]?.sessionAssetUri, image.sessionAssetUri);
  assert.equal(equivalent(cached, updated), false);
  assert.equal(equivalent(updated, merge(updated, hydrated)), true);
});

test('attachment-only hydration invalidates an otherwise identical cached conversation', () => {
  const cached = conversation([message({ id: 'persisted' })]);
  const hydrated = conversation([message({ id: 'persisted', attachments: [image] })]);
  assert.equal(equivalent(cached, hydrated), false);
});

test('different persisted messages never inherit an old image', () => {
  const old = conversation([message({ id: 'old', attachments: [image] })]);
  const next = conversation([message({ id: 'new', content: 'A separate message' })]);
  const updated = merge(old, next);
  assert.equal(updated.messages.find(row => row.id === 'new').attachments, undefined);
});
