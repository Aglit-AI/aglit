/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />

import { describe, expect, it, jest } from '@jest/globals';

const requestRuntimeApiMock = jest.fn<(...args: any[]) => Promise<any>>();
let mockedAccountDevices: any[] = [];
let mockedAccountAuthenticated = false;
jest.mock('../src/config/api-auth-storage', () => ({ getRemoteUserEmail: () => null }));
jest.mock('@aglit-ai/public-api-client', () => ({
  createPublicApiClient: () => ({
    invoke: async () => ({ success: true, devices: mockedAccountDevices }),
  }),
}));
jest.mock('@aglit-ai/types', () => ({
  ...jest.requireActual<any>('@aglit-ai/types'),
  requestRuntimeApi: (...args: any[]) => requestRuntimeApiMock(...args),
}));
jest.mock('../src/stores/remoteBootstrapStore', () => ({
  useRemoteBootstrapStore: {
    getState: () => ({
      remoteAuthenticated: mockedAccountAuthenticated,
      remoteAuthResolved: mockedAccountAuthenticated,
      remoteHeaderDevices: mockedAccountDevices,
      remoteAccountLabel: 'allen@aglit.ai',
    }),
  },
}));

const reconcileHistorySummariesMock = jest.fn();
jest.mock('../src/stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({
      reconcileHistorySummaries: reconcileHistorySummariesMock,
    }),
  },
}));

const fetchJsonMock = jest.fn<(method: string, path: string) => Promise<unknown>>();

let mockedWorkspaceId: string | null = 'workspace-1';
let mockedDeviceId: string | null = 'device-1';
let mockedResolvedEmployeeId: string | null = 'agent-1';
let mockedRemoteAccessAuthReady = true;
let mockedRemoteScopeAuthReady = false;

jest.mock('../src/api/runtime-api', () => ({
  getRuntimeAPI: () => ({
    fetchJson: fetchJsonMock,
    getChat: jest.fn(),
  }),
}));

jest.mock('../src/config/api', () => ({
  getRemoteDeviceId: () => mockedDeviceId,
  getRemotePublicApiAuthHeaders: () => ({}),
  isRemoteAccessAuthReady: () => mockedRemoteAccessAuthReady,
  setPublicChatSessionOwnerToken: jest.fn(),
}));

jest.mock('../src/config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: true }),
}));

jest.mock('../src/utils/remoteScopedNavigation', () => ({
  getRemoteScopedReferenceIdFromUrl: () => mockedWorkspaceId,
}));

jest.mock('../src/stores/providerSettingsStore', () => ({
  useProviderSettingsStore: {
    getState: () => ({ showHiddenChats: false }),
  },
}));

jest.mock('../src/stores/remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: () => ({
      enabled: true,
      workspaceId: mockedWorkspaceId,
      deviceId: null,
      authReady: mockedRemoteScopeAuthReady,
      activeContext: mockedResolvedEmployeeId ? { resolvedEmployeeId: mockedResolvedEmployeeId } : null,
    }),
  },
}));

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
};

const makeChatResponse = (id: string) => ({
  summaries: [
    {
      id,
      employeeId: 'agent-1',
      agentName: 'Agle',
      title: id,
      lastActivity: '2026-06-04T00:00:00.000Z',
      messageCount: 1,
      toolExecutionCount: 0,
    },
  ],
  totalCount: 1,
  hasMore: false,
});

describe('sessionHistoryStore remote recents', () => {
  beforeEach(() => {
    jest.resetModules();
    fetchJsonMock.mockReset();
    reconcileHistorySummariesMock.mockReset();
    requestRuntimeApiMock.mockReset();
    mockedAccountDevices = [];
    mockedAccountAuthenticated = false;
    AbortSignal.timeout ??= () => new AbortController().signal;
    mockedWorkspaceId = 'workspace-1';
    mockedDeviceId = 'device-1';
    mockedResolvedEmployeeId = 'agent-1';
    mockedRemoteAccessAuthReady = true;
    mockedRemoteScopeAuthReady = false;
    window.history.replaceState(null, '', '/remote-access/devices/device-old');
  });

  it('reconciles fresh history when no Recent Chats dialog is mounted', async () => {
    fetchJsonMock.mockResolvedValue(makeChatResponse('fresh-chat'));
    const { useSessionHistoryStore } = await import('../src/stores/sessionHistoryStore');
    await useSessionHistoryStore.getState().loadRecentConversations(10);
    expect(reconcileHistorySummariesMock).toHaveBeenCalledTimes(1);
    expect(reconcileHistorySummariesMock.mock.calls[0][0]).toEqual(
      useSessionHistoryStore.getState().summaries
    );
    await useSessionHistoryStore.getState().loadRecentConversations(10);
    expect(reconcileHistorySummariesMock).toHaveBeenCalledTimes(1);
  });

  it('loads accessible devices independently and preserves each chat routing scope', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [
      { deviceId: 'mike', managedWorkspaces: [{ workspaceId: 'team' }] },
      { deviceId: 'agle', managedWorkspaces: [{ workspaceId: 'team' }] },
      { deviceId: 'offline', managedWorkspaces: [{ workspaceId: 'team' }] },
    ];
    requestRuntimeApiMock.mockImplementation(async options => {
      if (options.query.deviceId === 'offline') throw new Error('Offline');
      const response = makeChatResponse(options.query.deviceId + '-chat');
      response.summaries[0].lastActivity =
        options.query.deviceId === 'mike' ? '2026-09-11T02:00:00Z' : '2026-09-11T01:00:00Z';
      return { ok: true, json: async () => response };
    });
    const { useSessionHistoryStore } = await import('../src/stores/sessionHistoryStore');
    await useSessionHistoryStore.getState().loadRecentConversations(10);
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(3);
    expect(fetchJsonMock).not.toHaveBeenCalled();
    expect(
      useSessionHistoryStore
        .getState()
        .summaries.map(item => [item.id, item.sessionContext?.deviceId])
    ).toEqual([
      ['mike-chat', 'mike'],
      ['agle-chat', 'agle'],
    ]);
  });

  it('keeps transiently unavailable device rows while accepting fresh rows from healthy devices', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      mockedAccountAuthenticated = true;
      mockedAccountDevices = ['mike', 'agle'].map(deviceId => ({
        deviceId,
        managedWorkspaces: [{ workspaceId: 'team' }],
      }));
      let offline = false;
      requestRuntimeApiMock.mockImplementation(async options => {
        const device = options.query.deviceId;
        if (offline && device === 'mike') throw new Error('Network interrupted');
        const response = makeChatResponse(device + '-chat');
        response.summaries[0].lastActivity =
          device === 'mike' ? '2026-09-11T02:00:00Z' : '2026-09-11T01:00:00Z';
        response.summaries[0].title = offline ? 'Updated healthy chat' : device;
        return { ok: true, json: async () => response };
      });
      const { useSessionHistoryStore } = await import('../src/stores/sessionHistoryStore');
      const load = () =>
        useSessionHistoryStore
          .getState()
          .loadRecentConversations(10, undefined, 0, { force: true });
      await load();
      offline = true;
      jest.advanceTimersByTime(1000);
      await load();
      expect(useSessionHistoryStore.getState().summaries.map(item => item.id)).toEqual([
        'mike-chat',
        'agle-chat',
      ]);
      expect(useSessionHistoryStore.getState().summaries[1].title).toBe('Updated healthy chat');
      // Cached display rows must not be replayed as fresh lifecycle evidence.
      expect(
        (reconcileHistorySummariesMock.mock.calls.at(-1)?.[0] as any[]).map(item => item.id)
      ).toEqual(['agle-chat']);
      offline = false;
      jest.advanceTimersByTime(6000);
      await load();
      expect(useSessionHistoryStore.getState().summaries.map(item => item.id)).toEqual([
        'mike-chat',
        'agle-chat',
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the list stable through a complete transient outage and inventory reordering', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      mockedAccountAuthenticated = true;
      mockedAccountDevices = ['mike', 'agle'].map(deviceId => ({
        deviceId,
        managedWorkspaces: [{ workspaceId: 'team' }],
      }));
      let unavailable = false;
      requestRuntimeApiMock.mockImplementation(async options =>
        unavailable
          ? { ok: false, status: 503 }
          : {
              ok: true,
              json: async () => ({
                ...makeChatResponse(options.query.deviceId + '-chat'),
                defaultSummaries: makeChatResponse(options.query.deviceId + '-default').summaries,
              }),
            }
      );
      const { useSessionHistoryStore } = await import('../src/stores/sessionHistoryStore');
      const load = () =>
        useSessionHistoryStore
          .getState()
          .loadRecentConversations(10, undefined, 0, { force: true });
      await load();
      const initialIds = useSessionHistoryStore.getState().summaries.map(item => item.id);
      unavailable = true;
      jest.advanceTimersByTime(1000);
      await load();
      expect(useSessionHistoryStore.getState().summaries.map(item => item.id)).toEqual(initialIds);
      expect(useSessionHistoryStore.getState().defaultSummaries).toHaveLength(2);
      expect(useSessionHistoryStore.getState().nextOffset).toBe(initialIds.length);
      unavailable = false;
      mockedAccountDevices.reverse();
      jest.advanceTimersByTime(6000);
      await load();
      expect(useSessionHistoryStore.getState().summaries.map(item => item.id)).toEqual(initialIds);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([401, 403, 'removed', 'empty', 'filter'])(
    'does not retain stale rows after %s',
    async outcome => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        mockedAccountAuthenticated = true;
        mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{ workspaceId: 'team' }] }];
        requestRuntimeApiMock.mockResolvedValue({
          ok: true,
          json: async () => ({
            ...makeChatResponse('mike-chat'),
            defaultSummaries: makeChatResponse('mike-default').summaries,
          }),
        });
        const { useSessionHistoryStore } = await import('../src/stores/sessionHistoryStore');
        await useSessionHistoryStore.getState().loadRecentConversations(10);
        jest.advanceTimersByTime(1000);
        if (outcome === 'removed') mockedAccountDevices = [];
        else if (outcome === 'empty')
          requestRuntimeApiMock.mockResolvedValue({
            ok: true,
            json: async () => ({
              summaries: [],
              totalCount: 0,
              hasMore: false,
            }),
          });
        else if (outcome === 'filter')
          requestRuntimeApiMock.mockRejectedValue(new Error('Offline'));
        else
          requestRuntimeApiMock.mockResolvedValue({
            ok: false,
            status: outcome,
          });
        await useSessionHistoryStore
          .getState()
          .loadRecentConversations(10, outcome === 'filter' ? 'another-agent' : undefined, 0, {
            force: true,
          });
        expect(useSessionHistoryStore.getState().summaries).toEqual([]);
        expect(useSessionHistoryStore.getState().defaultSummaries).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    }
  );
});
