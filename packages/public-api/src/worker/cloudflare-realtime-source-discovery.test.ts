import assert from 'node:assert/strict';
import test from 'node:test';
import {
  storeCloudflareRealtimeSession,
  listCloudflareRealtimeSessionsForSourceScope,
  type CloudflareRealtimeEnv,
  type CloudflareRealtimeSessionRecord,
} from './cloudflare-realtime-sfu';

function setup() {
  const values = new Map<string, string>();
  let reads = 0;
  let lists = 0;
  const env: CloudflareRealtimeEnv = {
    USER_SESSIONS: {
      async get(key) { reads++; return values.get(key) ?? null; },
      async put(key, value) { values.set(key, value); },
      async delete(key) { values.delete(key); },
      async list() { lists++; return { keys: [], list_complete: true }; },
    },
  };
  return { env, values, counts: () => ({ reads, lists }) };
}
const scope = { deviceId: 'test-device', streamId: 'display-1' };

test('publisher outage polls share in-flight reads and still read current presence on later lookups', async () => {
  const store = setup();
  const results = await Promise.all(Array.from({ length: 20 }, () =>
    listCloudflareRealtimeSessionsForSourceScope(store.env, scope)));
  assert.ok(results.every(result => result.length === 0));
  assert.deepEqual(store.counts(), { reads: 1, lists: 1 });
  await listCloudflareRealtimeSessionsForSourceScope(store.env, scope);
  assert.deepEqual(store.counts(), { reads: 2, lists: 1 });
});

test('new live publishers are visible immediately despite a cached empty legacy scan', async () => {
  const store = setup();
  assert.deepEqual(await listCloudflareRealtimeSessionsForSourceScope(store.env, scope), []);
  const record: CloudflareRealtimeSessionRecord = {
    ...scope, realtimeSessionId: 'publisher', participantId: 'publisher',
    participantRole: 'publisher', participantSubject: 'test-subject',
    chatSessionId: 'test-chat', agentId: 'test-agent', createdAt: new Date().toISOString(),
    publisherLeaseRequired: true,
    publisherLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    tracks: [{ location: 'local', kind: 'video', trackName: 'video' }],
  };
  await storeCloudflareRealtimeSession(store.env, record);
  assert.deepEqual(await listCloudflareRealtimeSessionsForSourceScope(store.env, scope), [record]);
  assert.equal(store.counts().lists, 1);
});

test('negative discovery is isolated by device, stream and KV binding and expires', async context => {
  const store = setup();
  const otherStore = setup();
  let now = Date.now();
  context.mock.method(Date, 'now', () => now);
  await listCloudflareRealtimeSessionsForSourceScope(store.env, scope);
  await listCloudflareRealtimeSessionsForSourceScope(store.env, { ...scope, streamId: 'display-2' });
  await listCloudflareRealtimeSessionsForSourceScope(store.env, { ...scope, deviceId: 'other-device' });
  await listCloudflareRealtimeSessionsForSourceScope(otherStore.env, scope);
  assert.equal(store.counts().lists, 3);
  assert.equal(otherStore.counts().lists, 1);
  now += 5_001;
  await listCloudflareRealtimeSessionsForSourceScope(store.env, scope);
  assert.equal(store.counts().lists, 4);
});

test('failed legacy discovery does not poison the next attempt or become a cached empty result', async () => {
  const store = setup();
  const list = store.env.USER_SESSIONS.list;
  let fail = true;
  store.env.USER_SESSIONS.list = async options => {
    if (fail) { fail = false; throw new Error('KV unavailable'); }
    return list(options);
  };
  await assert.rejects(listCloudflareRealtimeSessionsForSourceScope(store.env, scope), /KV unavailable/);
  assert.deepEqual(await listCloudflareRealtimeSessionsForSourceScope(store.env, scope), []);
  assert.equal(store.counts().lists, 1);
});
