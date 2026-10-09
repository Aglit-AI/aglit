import { readChatRouteSession } from './chatRouteSessionRead';
import { resolveChatRouteTarget } from './chatRouteTarget';
import { readRecentChatSnapshot, deleteRecentChatSnapshot } from './recentChatSnapshotCache';

jest.mock('./recentChatSnapshotCache', () => ({
  readRecentChatSnapshot: jest.fn(),
  deleteRecentChatSnapshot: jest.fn(),
}));

const scope = { deviceId: 'device-a', agentId: 'agent-a' };
describe('chat route runtime read adapter', () => {
  it('shows only freshly authorized history while the dock account label is still hydrating', async () => {
    const onAuthorized = jest.fn();
    const getChat = jest.fn().mockResolvedValue({ conversation: {
      id: 'mobile-scenes', agentId: 'agent-a', messages: [], toolExecutions: [],
      sessionContext: { deviceId: 'device-a' },
    } });
    await expect(readChatRouteSession({ getChat }, 'mobile-scenes', scope, {
      account: null, onAuthorized,
    })).resolves.toBe(true);
    expect(onAuthorized).toHaveBeenCalledWith(expect.objectContaining({ freshHistory: true }));
    getChat.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
    onAuthorized.mockClear();
    await expect(readChatRouteSession({ getChat }, 'mobile-scenes', scope, {
      account: null, onAuthorized,
    })).rejects.toThrow('Denied');
    expect(onAuthorized).not.toHaveBeenCalled();
  });
  it('avoids the reproduced ambiguous ownerless read by selecting the recorded owner first', async () => {
    const getChat = jest.fn().mockImplementation(async (_id: string, owner: string | null) => {
      if (!owner) throw Object.assign(new Error('Ambiguous session ownership; specify agentId'), { status: 500 });
      return { conversation: { id: 'standup', agentId: owner } };
    });
    await expect(readChatRouteSession({ getChat }, 'standup', scope)).resolves.toBe(true);
    expect(getChat).toHaveBeenCalledTimes(1);
    expect(getChat.mock.calls[0][1]).toBe('agent-a');
    expect(getChat.mock.calls[0][4]).toEqual({ revalidateAuthorization: true, timeoutMs: 8_000 });
  });
  it('recovers a stale owner hint only through a fresh canonical read after 404', async () => {
    const getChat = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }))
      .mockResolvedValueOnce({ conversation: { id: 'standup', agentId: 'original-owner' } });
    await expect(readChatRouteSession({ getChat }, 'standup', scope)).resolves.toBe(true);
    expect(getChat.mock.calls.map(call => call[1])).toEqual(['agent-a', null]);
    expect(getChat.mock.calls[1][4]).toEqual({ revalidateAuthorization: true, timeoutMs: 8_000 });
  });
  it('does not expose cached history or retry again when the owner-specific ambiguity repair is denied', async () => {
    const getChat = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Ambiguous session ownership; specify agentId'), { status: 500 }))
      .mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
    const onAuthorized = jest.fn();
    await expect(readChatRouteSession({ getChat }, 'standup', scope, {
      account: 'account-a',
      cachedConversation: { id: 'standup', agentId: 'agent-a', messages: [], toolExecutions: [], sessionContext: { deviceId: 'device-a' } } as any,
      onAuthorized,
    })).rejects.toThrow('Denied');
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(onAuthorized).not.toHaveBeenCalled();
  });
  it.each([500, 502, 503, 504])(
    'recovers from one transient HTTP %s with a fresh permission read',
    async status => {
      const getChat = jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('Device unavailable'), { status }))
        .mockResolvedValueOnce({ conversation: { id: 'session', agentId: 'agent-a' } });
      await expect(readChatRouteSession({ getChat }, 'session', scope)).resolves.toBe(true);
      expect(getChat).toHaveBeenCalledTimes(2);
      expect(getChat.mock.calls[1]).toEqual(getChat.mock.calls[0]);
      expect(getChat.mock.calls[1][4]).toEqual({ revalidateAuthorization: true, timeoutMs: 8_000 });
    }
  );
  it('bounds retries and never exposes cached history when the retry is denied', async () => {
    const cached = {
      id: 'session',
      agentId: 'agent-a',
      messages: [],
      toolExecutions: [],
      sessionContext: { deviceId: 'device-a' },
    };
    const onAuthorized = jest.fn();
    const getChat = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('Proxy unavailable'), { status: 502 }))
      .mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
    await expect(
      readChatRouteSession({ getChat }, 'session', scope, {
        account: 'account-a',
        cachedConversation: cached as any,
        onAuthorized,
      })
    ).rejects.toThrow('Denied');
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(onAuthorized).not.toHaveBeenCalled();
    expect(deleteRecentChatSnapshot).toHaveBeenCalledWith({
      account: 'account-a',
      deviceId: 'device-a',
      agentId: 'agent-a',
      sessionId: 'session',
    });
  });
  it('revalidates authorization for every read with explicit scope and owner resolution', async () => {
    const getChat = jest
      .fn()
      .mockResolvedValue({ success: true, conversation: { sessionId: 'session' } });
    const api = { getChat };
    await expect(readChatRouteSession(api, 'session', scope)).resolves.toBe(true);
    await expect(readChatRouteSession(api, 'session', scope)).resolves.toBe(true);
    expect(getChat).toHaveBeenCalledTimes(2);
    expect(getChat).toHaveBeenLastCalledWith(
      'session',
      scope.agentId,
      { includeMessages: false, includeToolExecutions: false },
      scope.deviceId,
      { revalidateAuthorization: true, timeoutMs: 8_000 }
    );
  });
  it('permits task lookup only after a runtime HTTP 404', async () => {
    const getChat = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    const findTasks = jest.fn().mockResolvedValue([]);
    await expect(
      resolveChatRouteTarget('task', scope, {
        readSession: id => readChatRouteSession({ getChat }, id, scope),
        findTasks,
      })
    ).resolves.toBeNull();
    expect(findTasks).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 500])('does not look up tasks after HTTP %s', async status => {
    const error = Object.assign(new Error('Unavailable'), { status });
    const getChat = jest.fn().mockRejectedValue(error);
    const findTasks = jest.fn();
    await expect(
      resolveChatRouteTarget('task', scope, {
        readSession: id => readChatRouteSession({ getChat }, id, scope),
        findTasks,
      })
    ).rejects.toBe(error);
    expect(findTasks).not.toHaveBeenCalled();
  });
  it('rejects unsuccessful or empty responses instead of treating them as a missing chat', async () => {
    const getChat = jest.fn().mockResolvedValue({ success: false });
    await expect(readChatRouteSession({ getChat }, 'session', scope)).rejects.toThrow(
      'Chat unavailable'
    );
    getChat.mockResolvedValue({ success: true });
    await expect(readChatRouteSession({ getChat }, 'session', scope)).rejects.toThrow(
      'Chat unavailable'
    );
  });
  it('loads the bounded transcript in the permission read on a cold open', async () => {
    const conversation = {
      id: 'session',
      agentId: 'agent-a',
      messages: [{ content: 'Latest turn' }],
      toolExecutions: [],
      sessionContext: {},
    };
    const getChat = jest.fn().mockResolvedValue({ success: true, conversation });
    const onAuthorized = jest.fn();
    (readRecentChatSnapshot as jest.Mock).mockResolvedValue(null);
    await readChatRouteSession({ getChat }, 'session', scope, {
      account: 'account-a',
      onAuthorized,
    });
    expect(getChat).toHaveBeenCalledTimes(1);
    expect(getChat.mock.calls[0][2]).toMatchObject({
      includeMessages: true,
      includeToolExecutions: true,
      messageLimit: 20,
      toolExecutionLimit: 8,
      includeFullToolData: false,
    });
    expect(onAuthorized).toHaveBeenCalledWith({
      conversation: { ...conversation, sessionContext: { deviceId: 'device-a' } },
      freshHistory: true,
    });
  });
  it('adopts a durable transcript only after a fresh authorized read and uses current approval state', async () => {
    const cached = {
      id: 'session',
      agentId: 'agent-a',
      messages: [{ content: 'Cached turn' }],
      toolExecutions: [],
      pausedAction: { stale: true },
      sessionContext: { deviceId: 'device-a' },
    };
    (readRecentChatSnapshot as jest.Mock).mockResolvedValue(cached);
    let complete: (value: unknown) => void;
    const getChat = jest.fn(
      () =>
        new Promise(resolve => {
          complete = resolve;
        })
    ) as any;
    const onAuthorized = jest.fn();
    const pending = readChatRouteSession({ getChat }, 'session', scope, {
      account: 'account-a',
      onAuthorized,
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onAuthorized).not.toHaveBeenCalled();
    complete!({ conversation: { ...cached, messages: [], pausedAction: null } });
    await pending;
    expect(getChat.mock.calls[0][2]).toEqual({
      includeMessages: false,
      includeToolExecutions: false,
    });
    expect(onAuthorized.mock.calls[0][0]).toMatchObject({
      freshHistory: false,
      conversation: { messages: cached.messages, pausedAction: null },
    });
  });
  it.each([401, 403, 404, 410])(
    'never exposes a cached transcript after HTTP %s and removes its durable copy',
    async status => {
      (readRecentChatSnapshot as jest.Mock).mockResolvedValue({
        id: 'session',
        agentId: 'agent-a',
        messages: [],
        toolExecutions: [],
        sessionContext: { deviceId: 'device-a' },
      });
      const getChat = jest.fn().mockRejectedValue(Object.assign(new Error('Denied'), { status }));
      const onAuthorized = jest.fn();
      const pending = readChatRouteSession({ getChat }, 'session', scope, {
        account: 'account-a',
        onAuthorized,
      });
      if (status === 404) await expect(pending).resolves.toBe(false);
      else await expect(pending).rejects.toThrow('Denied');
      expect(onAuthorized).not.toHaveBeenCalled();
      expect(deleteRecentChatSnapshot).toHaveBeenCalledWith({
        account: 'account-a',
        deviceId: 'device-a',
        agentId: 'agent-a',
        sessionId: 'session',
      });
    }
  );
  it('rejects an in-memory snapshot from another employee before deciding which history to fetch', async () => {
    const onAuthorized = jest.fn();
    const getChat = jest.fn().mockResolvedValue({
      conversation: {
        id: 'session',
        agentId: 'agent-a',
        messages: [],
        toolExecutions: [],
        sessionContext: {},
      },
    });
    await readChatRouteSession({ getChat }, 'session', scope, {
      account: 'account-a',
      cachedConversation: {
        id: 'session',
        agentId: 'agent-a',
        sessionContext: { deviceId: 'device-b' },
      } as any,
      onAuthorized,
    });
    expect(getChat.mock.calls[0][2].includeMessages).toBe(true);
    expect(onAuthorized.mock.calls[0][0].conversation.sessionContext.deviceId).toBe('device-a');
  });
});

it('recovers the observed handshake timeout once without revealing unverified history', async () => {
  const onAuthorized = jest.fn();
  const conversation = { id: 'session', agentId: 'agent-a', messages: [], toolExecutions: [], sessionContext: { deviceId: 'device-a' } };
  const getChat = jest.fn().mockRejectedValueOnce(new DOMException('Handshake timed out', 'TimeoutError')).mockResolvedValueOnce({ conversation });
  await expect(readChatRouteSession({ getChat }, 'session', scope, { account: null, onAuthorized })).resolves.toBe(true);
  expect(getChat).toHaveBeenCalledTimes(2);
  expect(getChat.mock.calls[0][4].timeoutMs).toBe(8_000);
  expect(getChat.mock.calls[1][4].timeoutMs).toBe(30_000);
  expect(onAuthorized).toHaveBeenCalledTimes(1);
  getChat.mockReset().mockRejectedValue(new DOMException('Handshake timed out', 'TimeoutError'));
  onAuthorized.mockClear();
  await expect(readChatRouteSession({ getChat }, 'session', scope, { account: null, onAuthorized })).rejects.toThrow('Handshake timed out');
  expect(getChat).toHaveBeenCalledTimes(2);
  expect(onAuthorized).not.toHaveBeenCalled();
});

it('does not reveal cached history when a longer handshake retry is denied', async () => {
  const getChat = jest
    .fn()
    .mockRejectedValueOnce(new DOMException('Handshake timed out', 'TimeoutError'))
    .mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
  const onAuthorized = jest.fn();
  await expect(
    readChatRouteSession({ getChat }, 'session', scope, {
      account: 'account-a',
      cachedConversation: {
        id: 'session',
        agentId: 'agent-a',
        messages: [],
        toolExecutions: [],
        sessionContext: { deviceId: 'device-a' },
      } as any,
      onAuthorized,
    })
  ).rejects.toThrow('Denied');
  expect(getChat).toHaveBeenCalledTimes(2);
  expect(onAuthorized).not.toHaveBeenCalled();
});
