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
const { ModelConnectionService } = load('model-connection-service.ts', {});
const teamPoolId = 'local:team-pool:' + 'a'.repeat(32);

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
  const state = { revision: 1, preferred_connection_id: 'local:paid', endpoints: [],
    published_models: [], proxying_enabled: true, serving_enabled: false };
  const service = new ModelConnectionService({ ownerId: 'owner', scopeId: 'session',
    async nativeVoiceConnection() { return voicePreference ?? null; },
    async assertOwner() { if (!authorized) throw Error('Owner changed'); },
    async state() { return structuredClone(state); },
    async teamPool() {
      return { ...accounts[0], id: teamPoolId, name: 'Model Account Pool', readCredential: undefined };
    },
    async local() { return accounts; },
    async remote() { throw Error('No remote credential transfer expected'); },
    async dispatchCredential() { throw Error('No text inference expected'); },
  });
  return { service, state, accounts, reads, revokeOwner() { authorized = false; } };
}

test('the team pool never supplies provider credentials or native voice', async () => {
  const f = fixture();
  f.state.preferred_connection_id = teamPoolId;
  assert.equal((await f.service.snapshot()).selection.connection_id, teamPoolId);
  await assert.rejects(f.service.acquireNativeVoiceAccount(), /unavailable/);
  await assert.rejects(f.service.accessCredential('gpt-test', teamPoolId, 'attempt'), /unavailable/);
  assert.equal(f.reads.length, 0);
});

test('a direct account replacement or owner revocation invalidates its original call', async () => {
  for (const change of [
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
