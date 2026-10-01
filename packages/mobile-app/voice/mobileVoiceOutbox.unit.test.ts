/// <reference types="jest" />
import { MobileVoiceOutbox, type MobileVoiceTurn } from './mobileVoiceOutbox';
const scope = { agentId: 'employee', sessionId: 'chat', deviceId: 'device', workspaceId: null };
describe('durable native Voice outbox', () => {
  let records: MobileVoiceTurn[],
    account: string | null,
    deliver: jest.Mock,
    save: jest.Mock,
    outbox: MobileVoiceOutbox;
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  beforeEach(() => {
    jest.useFakeTimers();
    records = [];
    account = 'account-a';
    deliver = jest.fn(async () => {});
    save = jest.fn(async (turn: MobileVoiceTurn) => {
      records.push(turn);
    });
    outbox = new MobileVoiceOutbox({
      getAccountId: () => account,
      deliver,
      storage: {
        save,
        list: async owner => records.filter(turn => turn.accountId === owner),
        remove: async (owner, id) => {
          records = records.filter(turn => turn.accountId !== owner || turn.clientMessageId !== id);
        },
      },
    });
  });
  afterEach(() => {
    outbox.close();
    jest.useRealTimers();
  });
  it('persists later completed turns while the first request waits on the network', async () => {
    let finish!: () => void;
    deliver.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    await outbox.accept(scope, 'First request', 'first');
    await settle();
    await outbox.accept(scope, 'Second request', 'second');
    expect(records.map(turn => turn.clientMessageId)).toEqual(['first', 'second']);
    expect(deliver).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    expect(deliver.mock.calls.map(([turn]) => turn.clientMessageId)).toEqual(['first', 'second']);
    expect(records).toEqual([]);
  });
  it('retries an interrupted acknowledgement with the same persisted identity', async () => {
    deliver.mockRejectedValueOnce(new Error('connection interrupted'));
    await outbox.accept(scope, 'A completed request', 'same-id');
    await settle();
    expect(records).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(5_001);
    await settle();
    expect(deliver.mock.calls.map(([turn]) => turn.clientMessageId)).toEqual([
      'same-id',
      'same-id',
    ]);
    expect(records).toEqual([]);
  });
  it('never sends a saved request through another signed-in account', async () => {
    records.push({
      accountId: 'account-a',
      scope,
      text: 'Saved request',
      clientMessageId: 'saved',
      createdAt: 1,
    });
    account = 'account-b';
    outbox.resume();
    await settle();
    expect(deliver).not.toHaveBeenCalled();
    account = 'account-a';
    outbox.resume();
    await settle();
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it('resumes the new account after an old in-flight request is suspended', async () => {
    let finish!: () => void;
    deliver.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    await outbox.accept(scope, 'Old account request', 'old');
    await settle();
    outbox.suspend();
    account = 'account-b';
    await outbox.accept(scope, 'New account request', 'new');
    finish();
    await settle();
    expect(deliver.mock.calls.map(([turn]) => [turn.accountId, turn.clientMessageId])).toEqual([
      ['account-a', 'old'],
      ['account-b', 'new'],
    ]);
    expect(records).toEqual([]);
  });
  it('retains rejected authorization without repeated retries or deletion', async () => {
    deliver.mockRejectedValue(Object.assign(new Error('revoked'), { status: 403 }));
    await outbox.accept(scope, 'Saved request', 'saved');
    await settle();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(records).toHaveLength(1);
  });
  it('never sends speech that could not be persisted', async () => {
    save.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(outbox.accept(scope, 'Must survive restart', 'not-saved')).rejects.toThrow(
      'storage'
    );
    expect(deliver).not.toHaveBeenCalled();
  });
  it('fails closed on a reused request identity with another text or scope', async () => {
    records.push({
      accountId: 'account-a',
      scope,
      text: 'Original',
      clientMessageId: 'id',
      createdAt: 1,
    });
    await expect(outbox.accept(scope, 'Changed', 'id')).rejects.toThrow('different turn');
    expect(deliver).not.toHaveBeenCalled();
  });
  it('retains a revoked chat without blocking a different chat or changing retry identities', async () => {
    let restored = false;
    const newScope = { ...scope, sessionId: 'new-chat' };
    deliver.mockImplementation(async (turn: MobileVoiceTurn) => {
      if (turn.scope.sessionId === scope.sessionId && !restored) {
        throw Object.assign(new Error('revoked old chat'), { status: 403 });
      }
    });
    await outbox.accept(scope, 'Old chat request', 'old-id');
    await settle();
    await outbox.accept(newScope, 'New chat request', 'new-id');
    await settle();
    expect(deliver.mock.calls.map(([turn]) => turn.clientMessageId)).toEqual(['old-id', 'new-id']);
    expect(records.map(turn => turn.clientMessageId)).toEqual(['old-id']);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(deliver).toHaveBeenCalledTimes(2);
    restored = true;
    outbox.resume(true);
    await settle();
    expect(deliver.mock.calls.map(([turn]) => turn.clientMessageId)).toEqual(['old-id', 'new-id', 'old-id']);
    expect(records).toEqual([]);
  });

});
