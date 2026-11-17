const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function load(file, imports) {
  const module = { exports: {} };
  const code = transformSync(fs.readFileSync(path.join(__dirname, file), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  vm.runInNewContext(code, { module, exports: module.exports, Buffer, Date, AbortSignal,
    require(id) { if (id in imports) return imports[id]; return require(id); } });
  return module.exports;
}
const pools = load('local-model-pools.ts', {
  './model-account-pool': {
    createModelAccountPoolPolicyState: () => ({ cursor: 0, sticky: new Map() }),
    createModelAccountPool: () => { throw Error('Voice must not dispatch a text request'); },
  },
});
const { ModelConnectionService } = load('model-connection-service.ts', { './local-model-pools': pools });

function fixture(voicePreference) {
  let authorized = true;
  const reads = [];
  const account = (id, voice) => ({ id, name: id, kind: 'local', available: true,
    native_voice: voice, models: [{ id: 'gpt-test', provider: 'codex', name: 'Test' }],
    async readCredential() { reads.push(id); return { ownerId: 'owner', accountId: id,
      upstreamAccountId: id, provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex',
      apiKey: 'fixture-only-' + id, models: this.models }; },
    async dispatch() { throw Error('No text inference expected'); },
  });
  const accounts = [account('local:free', false), account('local:paid', true), account('local:other-paid', true)];
  const state = { revision: 1, preferred_connection_id: 'local:pool:test', endpoints: [],
    published_models: [], proxying_enabled: true, serving_enabled: false,
    pools: [{ id: 'local:pool:test', name: 'Pool', connection_ids: ['local:free', 'local:paid'] }] };
  const service = new ModelConnectionService({ ownerId: 'owner', scopeId: 'session',
    async nativeVoiceConnection() { return voicePreference ?? null; },
    async assertOwner() { if (!authorized) throw Error('Owner changed'); },
    async state(action) { assert.equal(action, 'read'); return structuredClone(state); },
    async local() { return accounts; },
    async remote() { throw Error('No remote credential transfer expected'); },
    async dispatchCredential() { throw Error('No text inference expected'); },
  });
  return { service, state, accounts, reads, revokeOwner() { authorized = false; } };
}

test('selected pool advertises voice and uses its eligible paid member, never the free member', async () => {
  const f = fixture();
  const snapshot = await f.service.snapshot();
  assert.equal(snapshot.selection.connection_id, 'local:pool:test');
  assert.equal(snapshot.connections.find(c => c.id === 'local:pool:test').native_voice, true);
  const voice = await f.service.acquireNativeVoiceAccount();
  assert.equal(voice.connectionId, 'local:pool:test');
  const headers = await voice.headers();
  assert.equal(headers['chatgpt-account-id'], 'local:paid');
  assert.equal(headers.authorization, 'Bearer fixture-only-local:paid');
  assert.ok(f.reads.length > 0);
  assert.ok(f.reads.every(id => id === 'local:paid'));
  assert.equal(f.state.preferred_connection_id, 'local:pool:test');
  assert.equal((await f.service.acquireNativeVoiceAccount()).namespace, voice.namespace);
});

test('a pool with no eligible paid member stays unavailable despite another paid account outside it', async () => {
  const f = fixture(); f.accounts[1].native_voice = false;
  assert.equal((await f.service.snapshot()).connections.find(c => c.id === 'local:pool:test').native_voice, false);
  await assert.rejects(f.service.acquireNativeVoiceAccount(), /unavailable/);
  assert.equal(f.reads.length, 0);
});

test('an expired paid member cannot enable pool voice', async () => {
  const f = fixture(); f.accounts[1].expiresAt = Date.now() - 1;
  assert.equal((await f.service.snapshot()).connections.find(c => c.id === 'local:pool:test').native_voice, false);
  await assert.rejects(f.service.acquireNativeVoiceAccount(), /unavailable/);
});

test('an active call cannot switch accounts after its paid member loses eligibility', async () => {
  const f = fixture(); f.state.pools[0].connection_ids.push('local:other-paid');
  const voice = await f.service.acquireNativeVoiceAccount();
  f.accounts[1].native_voice = false;
  await assert.rejects(voice.headers(), /unavailable/);
  assert.ok(f.reads.every(id => id === 'local:paid'));
});

test('pool edits, account replacement and owner revocation invalidate the original call', async () => {
  for (const change of [
    f => { f.state.pools[0].connection_ids = ['local:free']; },
    f => { f.accounts[1].readCredential = async () => ({ ownerId: 'owner', accountId: 'replacement',
      upstreamAccountId: 'replacement', provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', apiKey: 'fixture' }); },
    f => { f.state.preferred_connection_id = 'local:other-paid'; },
    f => f.revokeOwner(),
  ]) {
    const f = fixture(); const voice = await f.service.acquireNativeVoiceAccount(); change(f);
    await assert.rejects(voice.assertCurrent());
  }
});

test('direct paid accounts retain their existing voice path', async () => {
  const f = fixture(); f.state.preferred_connection_id = 'local:paid';
  assert.equal((await (await f.service.acquireNativeVoiceAccount()).headers())['chatgpt-account-id'], 'local:paid');
});


test('an admitted Grok voice account remains account-bound and never carries ChatGPT headers', async () => {
  const f = fixture();
  f.state.preferred_connection_id = 'local:paid';
  const account = f.accounts[1];
  account.models = [{ id: 'grok-test', provider: 'grok', name: 'Grok test' }];
  account.readCredential = async () => ({ ownerId: 'owner', accountId: 'original-grok-account',
    provider: 'xai', baseUrl: 'https://api.x.ai/v1', apiKey: 'fixture-grok-only', models: account.models });
  const voice = await f.service.acquireNativeVoiceAccount();
  assert.equal(voice.provider, 'grok');
  const headers = await voice.headers();
  assert.equal(headers.authorization, 'Bearer fixture-grok-only');
  assert.equal(headers['chatgpt-account-id'], undefined);
  account.native_voice = false;
  await assert.rejects(voice.assertCurrent(), /unavailable/);
});

test('an explicit model account is never replaced by a global voice preference',async()=>{
 const f=fixture('local:other-paid');const voice=await f.service.acquireNativeVoiceAccount('local:paid');
 assert.equal(voice.connectionId,'local:paid');assert.equal((await voice.headers())['chatgpt-account-id'],'local:paid');
 assert.ok(f.reads.every(id=>id==='local:paid'));
});

test('automatic account pool rotates distinct local credentials and skips unavailable members', async () => {
  const f = fixture();
  const poolId = 'local:pool:auto:codex';
  const sharedAccountKey = 'a'.repeat(64);
  f.accounts[1].account_key = sharedAccountKey;
  f.accounts[2].account_key = sharedAccountKey;
  const snapshot = await f.service.snapshot();
  const pool = snapshot.connections.find(connection => connection.id === poolId);
  assert.equal(pool.name, 'Pool (Rotate across accounts)');
  assert.equal(snapshot.selection.connection_id, 'local:pool:test');

  const first = await f.service.credential('gpt-test', undefined, poolId);
  const second = await f.service.credential('gpt-test', undefined, poolId);
  assert.notEqual(first.accountId, second.accountId);
  assert.ok([first.accountId, second.accountId].includes('local:free'));
  f.accounts[0].available = false;
  const remaining = await f.service.credential('gpt-test', undefined, poolId);
  assert.notEqual(remaining.accountId, 'local:free');

  // Both copies of the second identity expire. Discovery must not put
  // either copy back into rotation, even if a cached availability flag is true.
  f.accounts[0].available = true;
  f.accounts[1].expiresAt = Date.now() - 1;
  f.accounts[2].expiresAt = Date.now() - 1;
  const current = await f.service.credential('gpt-test', undefined, poolId);
  assert.equal(current.accountId, 'local:free');
});
