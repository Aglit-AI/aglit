import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountNativeConsumerVoiceAccount } from './consumer-account';
import { readLocalModelConnections } from '../local-model-connections';
import { ModelConnectionService } from '../model-connection-service';

test('a probed free consumer voice account mounts without text models, remains owner scoped, and revokes on logout', async t => {
  let now = Date.now(), failInitialization = false;
  t.mock.method(Date, 'now', () => now);
  const lifetime = new AbortController();
  let owner = true, revision = 'original', sockets = 0;
  const assertOwner = async () => { if (!owner) throw Error('Owner signed out'); };
  const account = await mountNativeConsumerVoiceAccount({ ownerId: 'fixture-native-owner', accountId: 'fixture-native-account',
    provider: 'claude', name: 'Claude consumer fixture', signal: lifetime.signal, assertOwner,
    async readSession() { return { ownerId: 'fixture-native-owner', accountId: 'fixture-native-account', provider: 'claude', revision,
      transport: { organizationId: '10000000-0000-4000-8000-000000000001', conversationId: '10000000-0000-4000-8000-000000000002',
        async postToolResult() { return { ok: true }; },
        openSocket() {
          sockets++; const listeners = new Map<string, any>();
          const socket = { readyState: 1, bufferedAmount: 0, binaryType: '',
            addEventListener(type: string, callback: any) { listeners.set(type, callback); }, send() {},
            close() { this.readyState = 3; listeners.get('close')?.({}); } };
          queueMicrotask(() => failInitialization ? listeners.get('close')?.({}) : listeners.get('message')?.({ data: JSON.stringify({ type: 'session_server_initialized' }) }));
          return socket;
        } } }; },
  });
  try {
    const local = await readLocalModelConnections('fixture-native-owner');
    assert.equal(sockets, 1); assert.equal(local.length, 1);
    assert.equal(local[0].native_voice, true); assert.deepEqual(local[0].models, []);
    assert.equal((await readLocalModelConnections('other-owner')).length, 0);
    let selectedVoice: string | null = account.connectionId;
    const service = new ModelConnectionService({ ownerId: 'fixture-native-owner', scopeId: 'original-login', assertOwner, nativeVoiceConnection: async () => selectedVoice,
      state: async () => ({ revision: 1, preferred_connection_id: null, endpoints: [], published_models: [], pools: [] }) as any,
      local: () => readLocalModelConnections('fixture-native-owner'), remote: async () => { throw Error('No remote'); } });
    await assert.rejects(() => service.acquireNativeVoiceAccount('local:codex'), 'explicit account selection cannot silently change providers');
    const voice = await service.acquireNativeVoiceAccount();
    assert.equal(voice.provider, 'claude'); assert.equal(voice.voice, 'buttery');
    assert.deepEqual(await voice.headers(), {});
    assert.equal((await service.catalog()).data.length, 0);
    assert.equal(sockets, 1, 'catalog reads reuse this exact revision initialization proof');
    selectedVoice = null; await assert.rejects(voice.assertCurrent);
    selectedVoice = account.connectionId;
    revision = 'changed'; await assert.rejects(voice.assertCurrent);
    revision = 'network-interruption'; failInitialization = true;
    assert.equal((await readLocalModelConnections('fixture-native-owner'))[0].available, false);
    const failedSockets = sockets;
    assert.equal((await readLocalModelConnections('fixture-native-owner'))[0].available, false);
    assert.equal(sockets, failedSockets, 'failed empty probes respect backoff');
    now += 30001; failInitialization = false;
    assert.equal((await readLocalModelConnections('fixture-native-owner'))[0].available, true);
    assert.equal(sockets, failedSockets + 1, 'only a new empty initialization is attempted after recovery');
    owner = false; await assert.rejects(() => service.acquireNativeVoiceAccount(account.connectionId));
    lifetime.abort(); assert.equal((await readLocalModelConnections('fixture-native-owner')).length, 0);
  } finally { account.close(); lifetime.abort(); }
});
