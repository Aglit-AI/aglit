/** @jest-environment node */
/// <reference types="jest" />
import { createSecureMobileVoiceOutboxStorage } from './secureMobileVoiceOutboxStorage';
import type { MobileVoiceTurn } from './mobileVoiceOutbox';
describe('secure native Voice persistence', () => {
  let values: Map<string, string>;
  let store: { getItemAsync: jest.Mock; setItemAsync: jest.Mock; deleteItemAsync: jest.Mock };
  const hash = async (value: string) => value.replace(/-/g, '_');
  const turn: MobileVoiceTurn = {
    accountId: 'account-a',
    scope: { deviceId: 'device', agentId: 'employee', sessionId: 'chat' },
    clientMessageId: 'turn-1',
    text: '🙂日本語'.repeat(400),
    createdAt: 123,
  };
  beforeEach(() => {
    values = new Map();
    store = {
      getItemAsync: jest.fn(async key => values.get(key) ?? null),
      setItemAsync: jest.fn(async (key, value) => {
        values.set(key, value);
      }),
      deleteItemAsync: jest.fn(async key => {
        values.delete(key);
      }),
    };
  });
  it('restores completed speech after recreating storage and separates accounts', async () => {
    await createSecureMobileVoiceOutboxStorage(store, hash).save(turn);
    const restarted = createSecureMobileVoiceOutboxStorage(store, hash);
    expect(await restarted.list('account-a')).toEqual([turn]);
    expect(await restarted.list('account-b')).toEqual([]);
    for (const [key, value] of values)
      if (!key.endsWith('_index'))
        expect(new TextEncoder().encode(value).byteLength).toBeLessThanOrEqual(1400);
  });
  it('does not publish a partial write as accepted work', async () => {
    store.setItemAsync.mockImplementationOnce(async () => {
      throw new Error('disk unavailable');
    });
    const storage = createSecureMobileVoiceOutboxStorage(store, hash);
    await expect(storage.save(turn)).rejects.toThrow('disk');
    expect(await storage.list(turn.accountId)).toEqual([]);
  });
  it('restores legacy accepted speech while discarding obsolete workspace routing', async () => {
    const storage = createSecureMobileVoiceOutboxStorage(store, hash);
    await storage.save({ ...turn, scope: { ...turn.scope, workspaceId: 'obsolete' } } as MobileVoiceTurn);
    expect(await createSecureMobileVoiceOutboxStorage(store, hash).list(turn.accountId)).toEqual([turn]);
  });
  it('rejects an incomplete committed payload instead of losing the request', async () => {
    const storage = createSecureMobileVoiceOutboxStorage(store, hash);
    await storage.save(turn);
    values.delete([...values.keys()].find(key => key.endsWith('_0'))!);
    await expect(storage.list(turn.accountId)).rejects.toThrow('incomplete');
  });
  it('serializes concurrent saves and removes only the acknowledged account/ID', async () => {
    const storage = createSecureMobileVoiceOutboxStorage(store, hash);
    await Promise.all([
      storage.save(turn),
      storage.save({ ...turn, clientMessageId: 'turn-2' }),
      storage.save({ ...turn, accountId: 'account-b' }),
    ]);
    await storage.remove('account-a', 'turn-1');
    expect((await storage.list('account-a')).map(item => item.clientMessageId)).toEqual(['turn-2']);
    expect(await storage.list('account-b')).toEqual([{ ...turn, accountId: 'account-b' }]);
  });
});
