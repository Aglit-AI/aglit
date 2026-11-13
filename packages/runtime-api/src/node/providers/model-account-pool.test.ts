import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ModelConnectionService, type LocalModelConnection } from './model-connection-service';
import { modelConnectionStore } from './model-connection-store';
import { createModelAccountPool } from './model-account-pool';

test('persisted owner pools: CAS, selection, publication, failover and removal', async () => {
  const database = new DatabaseSync(':memory:');
  const state = (action: string, payload: any) => Promise.resolve(modelConnectionStore(database, action, payload,
    fn => () => { database.exec('BEGIN IMMEDIATE'); try { const result = fn(); database.exec('COMMIT'); return result; } catch (error) { database.exec('ROLLBACK'); throw error; } }));
  const seen: string[] = [];
  let owner = true;
  const assertOwner = async () => { if (!owner) throw Error('revoked'); };
  const account = (id: string): LocalModelConnection => ({ id, name: id, kind: 'local', available: true, accountRevision: '1',
    models: [{ id: 'shared-model', name: 'Model', provider: 'openai' }],
    async dispatch() { seen.push(id); return { response: new Response(id === 'local:first' ? 'expired' : 'POOL_OK', { status: id === 'local:first' ? 401 : 200 }), release: async () => {} }; } });
  const local = async () => [account('local:first'), account('local:second')];
  const service = () => new ModelConnectionService({ ownerId: 'owner', scopeId: 'signed-in-session', assertOwner, state, local,
    remote: async () => { throw Error('no remote endpoints'); } });
  try {
    const saved = await service().savePool({ id: 'local:pool:main', name: 'My accounts', connection_ids: ['local:first', 'local:second'], expected_revision: 0 });
    assert.equal(saved.pools.length, 1); assert.equal(saved.connections.find(value => value.id === 'local:pool:main')?.models.length, 1);
    assert.equal(saved.selection.status, 'choice-required');
    await assert.rejects(service().savePool({ id: 'local:pool:other', name: 'Stale', connection_ids: ['local:first'], expected_revision: 0 }), /changed/);
    await assert.rejects(service().savePool({ id: 'local:pool:nested', name: 'Nested', connection_ids: ['local:pool:main'], expected_revision: 1 }));
    const preferred = await service().prefer('local:pool:main', saved.revision);
    assert.equal(preferred.selection.connection_id, 'local:pool:main');
    const published = await service().publish({ connection_id: 'local:pool:main', model_id: 'shared-model', published: true, expected_revision: preferred.revision });
    assert.equal((await service().catalog()).data[0].id, 'shared-model');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await service().dispatch({ model: 'shared-model', input: 'hello' } as any, new AbortController().signal, true);
      try { assert.equal(await result.response.text(), 'POOL_OK'); } finally { await result.release(); }
    }
    assert.deepEqual(seen, ['local:first', 'local:second', 'local:second']);
    const removed = await service().remove('local:pool:main', published.revision);
    assert.equal(removed.pools.length, 0); assert.equal(removed.serving_enabled, false); assert.equal(removed.preferred_connection_id, null);
    owner = false; await assert.rejects(service().snapshot());
  } finally { database.close(); }
});

test('cooldowns, credential revisions and stateful continuations cannot cross accounts', async () => {
  let now = 1000, revision = '1'; const seen: string[] = [];
  const lifetime = new AbortController();
  const pool = createModelAccountPool({ ownerId: 'owner', poolId: 'pool', signal: lifetime.signal, now: () => now,
    assertOwner: async () => {}, readAccounts: async () => ['a','b'].map(id => ({ ownerId: 'owner', id, revision, available: true, models: ['model'] })),
    transport: account => ({ close() {}, dispatch: async () => { seen.push(account.id);
      return { response: new Response('result', { status: account.id === 'a' && revision === '1' ? 429 : 200, headers: { 'retry-after': '120' } }), release: async () => {} }; } }),
  });
  const request = Buffer.from('{"model":"model","input":"hello"}');
  const first = await pool.dispatch(request, lifetime.signal); await first.release(); assert.deepEqual(seen, ['a','b']);
  const second = await pool.dispatch(request, lifetime.signal); await second.release(); assert.deepEqual(seen, ['a','b','b']);
  revision = '2'; const third = await pool.dispatch(request, lifetime.signal); await third.release(); assert.equal(seen[seen.length - 1], 'a');
  await assert.rejects(pool.dispatch(Buffer.from('{"model":"model","previous_response_id":"unknown"}'), lifetime.signal, 'new-session'));
  now += 121000; pool.close(); await assert.rejects(pool.models());
});

test('quota invalidation rotates immediately and cooldown or credential refresh cannot readmit it', async () => {
  let now = 1000, restored = true, revision = '1'; const seen: string[] = [];
  const lifetime = new AbortController();
  const pool = createModelAccountPool({ ownerId: 'owner', poolId: 'quota-pool', signal: lifetime.signal, now: () => now,
    assertOwner: async () => {}, readAccounts: async () => ['a','b'].map(id => ({ ownerId: 'owner', id, revision,
      available: id !== 'a' || restored, models: ['model'] })),
    transport: account => ({ close() {}, async dispatch() {
      seen.push(account.id);
      const exhausted = account.id === 'a' && revision === '1';
      if (exhausted) restored = false;
      return { response: new Response('result', { status: exhausted ? 429 : 200 }), release: async () => {} };
    } }),
  });
  const request = Buffer.from('{"model":"model","input":"hello"}');
  const first = await pool.dispatch(request, lifetime.signal); await first.release(); assert.deepEqual(seen, ['a','b']);
  now += 121000; revision = '2';
  const next = await pool.dispatch(request, lifetime.signal); await next.release();
  const stillExhausted = await pool.dispatch(request, lifetime.signal); await stillExhausted.release();
  assert.deepEqual(seen, ['a','b','b','b']);
  restored = true;
  const other = await pool.dispatch(request, lifetime.signal); await other.release();
  const recovered = await pool.dispatch(request, lifetime.signal); await recovered.release();
  assert.equal(seen[seen.length - 1], 'a');
  pool.close();
});


test('Responses IDs pin their original account across service recreation', async () => {
  const { createModelAccountPoolPolicyState } = await import('./model-account-pool');
  const policyState = createModelAccountPoolPolicyState(), seen: string[] = [];
  const lifetime = new AbortController();
  const make = () => createModelAccountPool({ ownerId: 'owner', poolId: 'pool', signal: lifetime.signal, policyState,
    assertOwner: async () => {}, readAccounts: async () => ['a','b'].map(id => ({ ownerId: 'owner', id, revision: '1', available: true, models: ['model'] })),
    transport: account => ({ close() {}, async dispatch() { seen.push(account.id);
      return { response: new Response(JSON.stringify({ id: 'resp_' + account.id, object: 'response', output: [] })), release: async () => {} }; } }),
  });
  const first = await make().dispatch(Buffer.from('{"model":"model","input":"hello"}'), lifetime.signal);
  await first.response.text(); await first.release();
  const second = await make().dispatch(Buffer.from('{"model":"model","previous_response_id":"resp_a","input":"continue"}'), lifetime.signal);
  await second.response.text(); await second.release();
  assert.deepEqual(seen, ['a','a']);
  await assert.rejects(make().dispatch(Buffer.from('{"model":"model","previous_response_id":"unknown"}'), lifetime.signal));
});

test('a stream failure never starts another account request', async () => {
  const lifetime = new AbortController(), seen: string[] = [];
  const pool = createModelAccountPool({ ownerId: 'owner', poolId: 'pool', signal: lifetime.signal,
    assertOwner: async () => {}, readAccounts: async () => ['a','b'].map(id => ({ ownerId: 'owner', id, revision: '1', available: true, models: ['model'] })),
    transport: account => ({ close() {}, async dispatch() { seen.push(account.id); let sent = false;
      return { response: new Response(new ReadableStream({ pull(controller) {
        if (!sent) { sent = true; controller.enqueue(new TextEncoder().encode('data: {"type":"response.created","response":{"id":"resp_a"}}\n\n')); }
        else controller.error(Error('upstream disconnected'));
      } }), { headers: { 'content-type': 'text/event-stream' } }), release: async () => {} }; } }),
  });
  const result = await pool.dispatch(Buffer.from('{"model":"model","input":"hello","stream":true}'), lifetime.signal);
  try { await assert.rejects(result.response.text(), /upstream disconnected/); assert.deepEqual(seen, ['a']); }
  finally { await result.release(); }
});
