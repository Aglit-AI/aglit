import fs from 'fs';
import path from 'path';
import ts from 'typescript';

import { AsyncSubscriptionClaims } from './asyncSubscriptionClaims';
import * as connectionDispatch from './sessionConnectionStateDispatch';
import * as notificationThrottle from './sessionNotificationThrottle';

type Manager = typeof import('./sessionEventsManager').sessionEventsManager;
const scope = { deviceId: 'device-a' };

// Compile only this Vite module, replacing its debug-only import.meta environment.
// This keeps the real transport and lease implementation under test in CommonJS Jest.
function loadManager(runtimeAPI: Record<string, unknown>): Manager {
  const source = fs.readFileSync(path.join(__dirname, 'sessionEventsManager.ts'), 'utf8');
  const compiled = ts.transpileModule(source.replace(/import\.meta/g, '({ env: {} })'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const dependencies: Record<string, unknown> = {
    '../../api/runtime-api': { runtimeAPI, getRuntimeAPI: () => runtimeAPI },
    '../../stores/sessionHistoryStore': { useSessionHistoryStore: { getState: () => ({}) } },
    '../../stores/voiceServiceStore': { useVoiceServiceStore: { getState: () => ({}) } },
    '../../analytics': { default: {} },
    '../../config/api': {
      getPublicChatAuthSessionId: () => null,
      isRemoteAccessPagePath: () => false,
    },
    '../../config/remote-route-paths': { isRemoteDeviceOnlySurfaceRoutePath: () => true },
    '../../config/remote-runtime': {
      getRemoteRuntime: () => ({ enabled: false }),
      isUserRemoteRuntime: () => false,
    },
    '../useConversationPipeline': { createConversationPipeline: () => ({}) },
    '../../utils/symmetricCrypto': {},
    './asyncSubscriptionClaims': { AsyncSubscriptionClaims },
    './sessionNotificationThrottle': notificationThrottle,
    './sessionConnectionStateDispatch': connectionDispatch,
  };
  const exports: Record<string, unknown> = {};
  new Function('require', 'exports', compiled)((id: string) => {
    if (!(id in dependencies)) throw new Error(`Unexpected dependency: ${id}`);
    return dependencies[id];
  }, exports);
  return exports.sessionEventsManager as Manager;
}

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('retained session event streams', () => {
  let manager: Manager;
  let urls: jest.Mock;
  let streams: Array<{ signal: AbortSignal; emit: (event: object) => void; end: () => void }>;

  beforeEach(() => {
    jest.useFakeTimers();
    streams = [];
    urls = jest.fn(() => 'https://example.test/events');
    manager = loadManager({
      getSessionEventsStreamUrl: urls,
      securityUrlNeedsSigning: () => false,
      getContext: () => 'local',
      getRequestHeaders: async () => ({}),
    });
    (fetch as jest.Mock).mockImplementation(async (_url, { signal }) => {
      let resolveRead: (value: unknown) => void;
      let rejectRead: (error: unknown) => void;
      const read = () =>
        new Promise((resolve, reject) => {
          resolveRead = resolve;
          rejectRead = reject;
        });
      signal.addEventListener('abort', () =>
        rejectRead?.(new DOMException('Aborted', 'AbortError'))
      );
      streams.push({
        signal,
        emit: event =>
          resolveRead({
            done: false,
            value: new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`),
          }),
        end: () => resolveRead({ done: true }),
      });
      return { ok: true, headers: { get: () => null }, body: { getReader: () => ({ read }) } };
    });
  });

  afterEach(async () => {
    for (const session of manager.getActiveSessions()) manager.unsubscribeFromSession(session);
    await settle();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('deduplicates identified cross-stream replays without dropping equal-text messages', () => {
    const event = {
      type: 'message_added',
      message: {
        id: 'codex-item-one',
        role: 'assistant',
        content: 'Both owners are active.',
        timestamp: '2026-09-30T10:59:16.678Z',
      },
    };
    manager.injectEvent('session', event);
    manager.injectEvent('session', {
      ...event,
      message: { ...event.message, timestamp: '2026-09-30T10:59:16.679Z' },
    });
    expect(manager.getSessionEvents('session')).toHaveLength(1);
    manager.injectEvent('session', {
      ...event,
      message: { ...event.message, id: 'codex-item-two' },
    });
    expect(manager.getSessionEvents('session')).toHaveLength(2);
  });

  it('shares one stream and closes only on the last, idempotent release', async () => {
    const releaseA = manager.retainSession('session', 'agent', scope);
    const releaseB = manager.retainSession('session', 'agent', scope);
    await settle();
    expect(streams).toHaveLength(1);
    releaseA();
    releaseA();
    expect(streams[0].signal.aborted).toBe(false);
    expect(manager.isSubscribed('session')).toBe(true);
    releaseB();
    expect(streams[0].signal.aborted).toBe(true);
    expect(manager.isTracking('session')).toBe(false);
  });

  it.each([401, 403, 404])(
    'stops automatic reconnect after HTTP %s and permits explicit recovery',
    async status => {
      const fetchMock = fetch as jest.Mock;
      const before = fetchMock.mock.calls.length;
      fetchMock.mockResolvedValueOnce({ ok: false, status, body: null });
      const release = manager.retainSession('denied-session', 'agent', scope);
      await settle();
      expect(manager.getConnectionState('denied-session')).toBe('disconnected');
      await manager.subscribeToSession('denied-session', 'agent', scope);
      jest.advanceTimersByTime(120_000);
      await settle();
      expect(fetchMock.mock.calls.length - before).toBe(1);
      await manager.forceReconnect('denied-session', 'agent');
      await settle();
      expect(streams).toHaveLength(1);
      expect(manager.getConnectionState('denied-session')).toBe('connected');
      expect(urls).toHaveBeenLastCalledWith('denied-session', 'agent', scope);
      release();
    }
  );

  it('stops reconnect when the runtime transport throws an authorization error', async () => {
    const fetchMock = fetch as jest.Mock;
    const before = fetchMock.mock.calls.length;
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
    const release = manager.retainSession('denied-session', 'agent', scope);
    await settle();
    jest.advanceTimersByTime(120_000);
    await settle();
    expect(fetchMock.mock.calls.length - before).toBe(1);
    expect(manager.getConnectionState('denied-session')).toBe('disconnected');
    release();
  });

  it('still reconnects after a temporary server failure', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 503, body: null });
    const release = manager.retainSession('temporary-session', 'agent', scope);
    await settle();
    expect(manager.getConnectionState('temporary-session')).toBe('reconnecting');
    jest.advanceTimersByTime(1000);
    await settle();
    expect(streams).toHaveLength(1);
    expect(manager.getConnectionState('temporary-session')).toBe('connected');
    release();
  });

  it('preserves an existing subscription after the view releases it', async () => {
    await manager.subscribeToSession('session', 'agent', scope);
    const release = manager.retainSession('session', 'agent', scope);
    await settle();
    release();
    expect(streams).toHaveLength(1);
    expect(streams[0].signal.aborted).toBe(false);
    expect(manager.isSubscribed('session')).toBe(true);
  });

  it('keeps receiving after session_stop and reconnects until the view closes', async () => {
    const release = manager.retainSession('session', 'agent', scope);
    await settle();
    streams[0].emit({ type: 'session_stop' });
    await settle();
    expect(manager.getSessionEvents('session')).toEqual([
      expect.objectContaining({ type: 'session_stop' }),
    ]);
    expect(streams[0].signal.aborted).toBe(false);
    streams[0].end();
    await settle();
    jest.advanceTimersByTime(1000);
    await settle();
    expect(streams).toHaveLength(2);
    expect(urls).toHaveBeenLastCalledWith('session', 'agent', scope);
    release();
    expect(streams[1].signal.aborted).toBe(true);
    jest.advanceTimersByTime(30000);
    await settle();
    expect(streams).toHaveLength(2);
  });

  it('receives the persisted lifecycle card after an optimistic Stop without reviving work', async () => {
    const release = manager.retainSession('session', 'agent', scope);
    await settle();
    manager.unsubscribeFromSession('session', { preserveRetained: true });
    expect(streams[0].signal.aborted).toBe(false);
    const message = {
      id: 'session:agent:message:42',
      role: 'system',
      content: 'User paused this task',
      timestamp: '2026-10-07T17:00:00.000Z',
      metadata: {
        source: 'task_lifecycle',
        taskLifecycle: { action: 'paused', actorLabel: 'User', eventId: 'stop' },
      },
    };
    streams[0].emit({ type: 'message_added', message });
    await settle();
    expect(manager.getSessionEvents('session')).toEqual([
      expect.objectContaining({ type: 'message_added', message }),
    ]);
    release();
    expect(streams[0].signal.aborted).toBe(true);
  });

  it('still releases an unretained session when Stop is requested', async () => {
    await manager.subscribeToSession('session', 'agent', scope);
    await settle();
    manager.unsubscribeFromSession('session', { preserveRetained: true });
    expect(streams[0].signal.aborted).toBe(true);
    expect(manager.isTracking('session')).toBe(false);
  });

  it('deduplicates one durable message delivered by session and global streams', () => {
    const message = {
      role: 'assistant',
      content: 'The audited reply is ready.',
      timestamp: '2026-09-20T20:18:37.339Z',
      metadata: { source: 'respond_to_user', fromRespondToUserTool: true },
    };

    manager.injectEvent('session', {
      type: 'message_added',
      timestamp: '2026-09-20T20:18:37.400Z',
      message,
    } as any);
    manager.injectEvent('session', {
      type: 'message_added',
      timestamp: '2026-09-20T20:18:37.800Z',
      message,
    } as any);

    expect(manager.getSessionEvents('session')).toEqual([
      expect.objectContaining({ type: 'message_added', message }),
    ]);
  });

  it.each([
    ['agent', 'agent-b', scope],
    ['device', 'agent', { ...scope, deviceId: 'device-b' }],
  ])(
    'rebinds when the %s changes without retaining old events',
    async (_label, agent, nextScope) => {
      const releaseA = manager.retainSession('session', 'agent', scope);
      await settle();
      streams[0].emit({ type: 'session_stop' });
      await settle();
      const releaseB = manager.retainSession('session', agent as string, nextScope as typeof scope);
      await settle();
      expect(streams).toHaveLength(2);
      expect(streams[0].signal.aborted).toBe(true);
      expect(urls).toHaveBeenLastCalledWith('session', agent, nextScope);
      expect(manager.getSessionEvents('session')).toEqual([]);
      releaseA();
      expect(streams[1].signal.aborted).toBe(false);
      releaseB();
      expect(streams[1].signal.aborted).toBe(true);
    }
  );
});
