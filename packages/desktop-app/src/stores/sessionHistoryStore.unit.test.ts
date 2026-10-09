/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />

import { describe, expect, it, jest } from '@jest/globals';

const requestRuntimeApiMock = jest.fn<(...args: any[]) => Promise<any>>();
let mockedAccountDevices: any[] = [];
let mockedAccountAuthenticated = false;
let mockedAccountLabel = 'allen@aglit.ai';
let mockedHeaderDeviceId: string | null = null;
jest.mock('@aglit-ai/public-api-client', () => ({
  createPublicApiClient: () => ({
    invoke: async () => ({ success: true, devices: mockedAccountDevices }),
  }),
}));
jest.mock('@aglit-ai/types', () => ({
  ...jest.requireActual<any>('@aglit-ai/types'),
  requestRuntimeApi: (...args: any[]) => requestRuntimeApiMock(...args),
}));
jest.mock('./remoteBootstrapStore', () => ({
  useRemoteBootstrapStore: {
    getState: () => ({
      remoteAuthenticated: mockedAccountAuthenticated,
      remoteAuthResolved: mockedAccountAuthenticated,
      remoteHeaderDevices: mockedAccountDevices,
      remoteAccountLabel: mockedAccountLabel,
      remoteHeaderSelectedDeviceId: mockedHeaderDeviceId,
    }),
  },
}));

const reconcileHistorySummariesMock = jest.fn();
jest.mock('./sessionStreamingStore', () => ({
  useSessionStreamingStore: {
    getState: () => ({ reconcileHistorySummaries: reconcileHistorySummariesMock }),
  },
}));

const fetchJsonMock = jest.fn<(method: string, path: string) => Promise<unknown>>();

let mockedDeviceId: string | null = 'device-1';
let mockedResolvedAgentId: string | null = 'agent-1';
let mockedRemoteAccessAuthReady = true;
let mockedRemoteScopeAuthReady = false;

jest.mock('../api/runtime-api', () => ({
  getRuntimeAPI: () => ({
    fetchJson: fetchJsonMock,
    getChat: jest.fn(),
  }),
}));

jest.mock('../config/api', () => ({
  getRemoteDeviceId: () => mockedDeviceId,
  getRemotePublicApiAuthHeaders: () => ({}),
  isRemoteAccessAuthReady: () => mockedRemoteAccessAuthReady,
  setPublicChatSessionOwnerToken: jest.fn(),
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: true }),
}));


jest.mock('./providerSettingsStore', () => ({
  useProviderSettingsStore: {
    getState: () => ({ showHiddenChats: false }),
  },
}));

jest.mock('./remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: () => ({
      enabled: true,
      deviceId: null,
      authReady: mockedRemoteScopeAuthReady,
      activeContext: mockedResolvedAgentId ? { resolvedAgentId: mockedResolvedAgentId } : null,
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
      agentId: 'agent-1',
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
    mockedAccountLabel = 'allen@aglit.ai';
    mockedHeaderDeviceId = null;
    AbortSignal.timeout ??= () => new AbortController().signal;
    mockedDeviceId = 'device-1';
    mockedResolvedAgentId = 'agent-1';
    mockedRemoteAccessAuthReady = true;
    mockedRemoteScopeAuthReady = false;
    window.history.replaceState(null, '', '/remote-access/devices/device-old');
  });

  it('advances past a consumed hidden page to a later visible match', async () => {
    fetchJsonMock.mockImplementation(async (_method, requestPath) => {
      const offset = Number(new URL(requestPath, 'https://example.test').searchParams.get('offset'));
      return { ...makeChatResponse(offset === 0 ? 'resume-helper' : 'later-match'), totalCount: 2, hasMore: offset === 0 };
    });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    await useSessionHistoryStore.getState().loadRecentConversations(1);
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
    expect(useSessionHistoryStore.getState().nextOffset).toBe(1);
    await useSessionHistoryStore.getState().loadRecentConversations(1, undefined, useSessionHistoryStore.getState().nextOffset);
    expect(useSessionHistoryStore.getState().summaries[0].id).toBe('later-match');
    expect(useSessionHistoryStore.getState().hasMore).toBe(false);
    expect(fetchJsonMock).toHaveBeenCalledTimes(2);
  });

  it('advances cumulative scoped history before hiding consumed rows', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const rows = [makeChatResponse('resume-helper').summaries[0], { ...makeChatResponse('later-match').summaries[0], lastActivity: '2026-06-03T00:00:00.000Z' }];
    requestRuntimeApiMock.mockImplementation(async options => ({ ok: true, json: async () => ({ summaries: rows.slice(0, options.query.limit), totalCount: 2, hasMore: options.query.limit < 2 }) }));
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    const selected = { employeeScope: { deviceId: 'mike' } };
    await load(1, undefined, 0, selected);
    expect(useSessionHistoryStore.getState()).toMatchObject({ summaries: [], nextOffset: 1, hasMore: true });
    await load(1, undefined, useSessionHistoryStore.getState().nextOffset, selected);
    expect(useSessionHistoryStore.getState().summaries[0].id).toBe('later-match');
    expect(useSessionHistoryStore.getState()).toMatchObject({ nextOffset: 2, hasMore: false });
    expect(requestRuntimeApiMock.mock.calls.map(([options]) => [options.query.deviceId, options.query.limit, options.query.offset])).toEqual([['mike', 1, 0], ['mike', 2, 0]]);
  });

  it('counts duplicate backend rows as consumed and stops a non-advancing empty page', async () => {
    fetchJsonMock.mockResolvedValueOnce({ ...makeChatResponse('first'), hasMore: true })
      .mockResolvedValueOnce({ ...makeChatResponse('first'), hasMore: true })
      .mockResolvedValueOnce({ summaries: [], totalCount: 5, hasMore: true });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    await load(1);
    await load(1, undefined, useSessionHistoryStore.getState().nextOffset);
    expect(useSessionHistoryStore.getState()).toMatchObject({ nextOffset: 2 });
    expect(useSessionHistoryStore.getState().summaries).toHaveLength(1);
    await load(1, undefined, useSessionHistoryStore.getState().nextOffset);
    expect(useSessionHistoryStore.getState()).toMatchObject({ nextOffset: 2, hasMore: false, loading: false });
    expect(fetchJsonMock.mock.calls.map(([, requestPath]) => Number(new URL(requestPath, 'https://example.test').searchParams.get('offset')))).toEqual([0, 1, 2]);
  });

  it('reaches the later applicable-filter match after a whole page has no visible matches', async () => {
    const { DEFAULT_RECENT_CHAT_FILTERS, matchesRecentChatFilters } = await import('../components/recentChatFilters');
    const filters = { ...DEFAULT_RECENT_CHAT_FILTERS, tag: 'wanted' };
    fetchJsonMock.mockImplementation(async (_method, requestPath) => {
      const offset = Number(new URL(requestPath, 'https://example.test').searchParams.get('offset'));
      return { ...makeChatResponse(offset === 0 ? 'no-match' : 'later-match'), totalCount: 2, hasMore: offset === 0 };
    });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    const visible = () => useSessionHistoryStore.getState().summaries.filter(row => matchesRecentChatFilters(row, false, { tags: row.id === 'later-match' ? ['wanted'] : [] }, filters, '2026-06-01'));
    await load(1);
    expect(visible()).toEqual([]);
    await load(1, undefined, useSessionHistoryStore.getState().nextOffset);
    expect(visible().map(row => row.id)).toEqual(['later-match']);
    expect(useSessionHistoryStore.getState().hasMore).toBe(false);
    expect(fetchJsonMock).toHaveBeenCalledTimes(2);
  });

  it('reconciles fresh history when no Recent Chats dialog is mounted', async () => {
    fetchJsonMock.mockResolvedValue(makeChatResponse('fresh-chat'));
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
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
      { deviceId: 'mike', managedWorkspaces: [{  }] },
      { deviceId: 'agle', managedWorkspaces: [{  }] },
      { deviceId: 'offline', managedWorkspaces: [{  }] },
    ];
    requestRuntimeApiMock.mockImplementation(async options => {
      if (options.query.deviceId === 'offline') throw new Error('Offline');
      const response = makeChatResponse(options.query.deviceId + '-chat');
      response.summaries[0].lastActivity =
        options.query.deviceId === 'mike' ? '2026-09-11T02:00:00Z' : '2026-09-11T01:00:00Z';
      return { ok: true, json: async () => response };
    });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    await useSessionHistoryStore.getState().loadRecentConversations(10);
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(3);
    expect(fetchJsonMock).not.toHaveBeenCalled();
    expect(
      useSessionHistoryStore
        .getState()
        .summaries.map(item => [
          item.id,
          item.sessionContext?.deviceId,
        ])
    ).toEqual([
      ['mike-chat', 'mike'],
      ['agle-chat', 'agle'],
    ]);
  });

  it('does not use device inventory before account authentication', async () => {
    mockedAccountDevices = [
      { deviceId: 'unverified', managedWorkspaces: [{  }] },
    ];
    fetchJsonMock.mockResolvedValue(makeChatResponse('current-chat'));
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    await useSessionHistoryStore.getState().loadRecentConversations(10);
    expect(requestRuntimeApiMock).not.toHaveBeenCalled();
  });

  it('requests only the selected employee within the authenticated inventory', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [
      {
        deviceId: 'mike',
        managedWorkspaces: [{  }, {  }],
      },
      { deviceId: 'miki', managedWorkspaces: [{  }] },
    ];
    requestRuntimeApiMock.mockImplementation(async options => ({
      ok: true,
      json: async () => makeChatResponse(options.query.deviceId + '-chat'),
    }));
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    await useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, {
      employeeScope: { deviceId: 'mike',  },
    });
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(1);
    expect(requestRuntimeApiMock.mock.calls[0][0].query).toMatchObject({
      deviceId: 'mike',
    });
    await useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, {
      employeeScope: { deviceId: 'inaccessible',  },
    });
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(1);
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
  });

  it('reuses selected background history when the dialog opens during and after preload', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const pending = createDeferred<any>();
    requestRuntimeApiMock.mockReturnValue(pending.promise);
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const options = { employeeScope: { deviceId: 'mike' } };
    const preload = useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, options);
    const opening = useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, options);
    await Promise.resolve();
    await Promise.resolve();
    pending.resolve({ ok: true, json: async () => makeChatResponse('warmed-chat') });
    await Promise.all([preload, opening]);
    const reopened = await useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, options);
    expect(reopened).toEqual({ success: true, skipped: true });
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(1);
    expect(reconcileHistorySummariesMock).toHaveBeenCalledTimes(1);
    expect(useSessionHistoryStore.getState().summaries.map(row => row.id)).toEqual(['warmed-chat']);
  });

  it('rejects a late preload after the authenticated account changes', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const pending = createDeferred<any>();
    requestRuntimeApiMock.mockReturnValue(pending.promise);
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const preload = useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, {
      employeeScope: { deviceId: 'mike' },
    });
    await Promise.resolve();
    await Promise.resolve();
    mockedAccountLabel = 'another@aglit.ai';
    pending.resolve({ ok: true, json: async () => makeChatResponse('previous-account-chat') });
    expect(await preload).toEqual({ success: false, skipped: true });
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
    expect(reconcileHistorySummariesMock).not.toHaveBeenCalled();
  });

  it('retains a displaced header preload while the forced Tasks query owns the rows', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const headerResponse = createDeferred<any>();
    const tasksResponse = createDeferred<any>();
    requestRuntimeApiMock.mockImplementation(options =>
      options.query.agentId ? tasksResponse.promise : headerResponse.promise
    );
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    const selected = { employeeScope: { deviceId: 'mike' } };
    const preload = load(10, undefined, 0, selected);
    const tasks = load(20, 'agent-1', 0, { force: true });
    tasksResponse.resolve({ ok: true, json: async () => makeChatResponse('tasks-chat') });
    await tasks;
    headerResponse.resolve({ ok: true, json: async () => makeChatResponse('header-chat') });
    await preload;
    expect(useSessionHistoryStore.getState().summaries.map(row => row.id)).toEqual(['tasks-chat']);
    expect(await load(10, undefined, 0, selected)).toEqual({ success: true, skipped: true });
    expect(useSessionHistoryStore.getState().summaries.map(row => row.id)).toEqual(['header-chat']);
    await load(20, 'agent-1', 0);
    expect(useSessionHistoryStore.getState().summaries.map(row => row.id)).toEqual(['tasks-chat']);
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(2);
    expect(reconcileHistorySummariesMock).toHaveBeenCalledTimes(2);
    expect(useSessionHistoryStore.getState().loading).toBe(false);
  });

  it('joins a displaced in-flight preload when the header opens before Tasks finishes', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const headerResponse = createDeferred<any>();
    const tasksResponse = createDeferred<any>();
    requestRuntimeApiMock.mockImplementation(options =>
      options.query.agentId ? tasksResponse.promise : headerResponse.promise
    );
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    const selected = { employeeScope: { deviceId: 'mike' } };
    const preload = load(10, undefined, 0, selected);
    const tasks = load(20, 'agent-1', 0, { force: true });
    const opening = load(10, undefined, 0, selected);
    headerResponse.resolve({ ok: true, json: async () => makeChatResponse('header-chat') });
    await Promise.all([preload, opening]);
    tasksResponse.resolve({ ok: true, json: async () => makeChatResponse('tasks-chat') });
    await tasks;
    expect(useSessionHistoryStore.getState().summaries.map(row => row.id)).toEqual(['header-chat']);
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(2);
    expect(useSessionHistoryStore.getState().loading).toBe(false);
  });

  it('invalidates completed competing pages on employee and account changes', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [
      { deviceId: 'mike', managedWorkspaces: [{}] },
      { deviceId: 'miki', managedWorkspaces: [{}] },
    ];
    requestRuntimeApiMock.mockImplementation(async options => ({
      ok: true, json: async () => makeChatResponse(mockedAccountLabel + '-' + options.query.deviceId),
    }));
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    await load(10, undefined, 0, { employeeScope: { deviceId: 'mike' } });
    await load(10, undefined, 0, { employeeScope: { deviceId: 'miki' } });
    await load(10, undefined, 0, { employeeScope: { deviceId: 'mike' } });
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(3);
    mockedAccountLabel = 'another@aglit.ai';
    await load(10, undefined, 0, { employeeScope: { deviceId: 'mike' } });
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(4);
    expect(useSessionHistoryStore.getState().summaries[0].id).toBe('another@aglit.ai-mike');
  });

  it('reuses an empty completed preload without starting a loading loop', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    requestRuntimeApiMock.mockResolvedValue({
      ok: true, json: async () => ({ summaries: [], totalCount: 0, hasMore: false }),
    });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    const selected = { employeeScope: { deviceId: 'mike' } };
    await load(10, undefined, 0, selected);
    await load(20, 'agent-1', 0);
    await load(10, undefined, 0, selected);
    await load(10, undefined, 0, selected);
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(2);
    expect(useSessionHistoryStore.getState()).toMatchObject({ summaries: [], loading: false, hasMore: false });
  });

  it('retains Tasks started before the selected header preload', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const tasksResponse = createDeferred<any>();
    requestRuntimeApiMock.mockImplementation(async options => options.query.agentId
      ? tasksResponse.promise
      : { ok: true, json: async () => makeChatResponse('header-chat') });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations;
    const tasks = load(20, 'agent-1', 0, { force: true });
    await load(10, undefined, 0, { employeeScope: { deviceId: 'mike' } });
    tasksResponse.resolve({ ok: true, json: async () => makeChatResponse('tasks-chat') });
    await tasks;
    await load(20, 'agent-1', 0);
    expect(requestRuntimeApiMock).toHaveBeenCalledTimes(2);
    expect(useSessionHistoryStore.getState().summaries[0].id).toBe('tasks-chat');
  });

  it('rejects a header response after employee selection changes before another load', async () => {
    mockedAccountAuthenticated = true;
    mockedHeaderDeviceId = 'mike';
    mockedAccountDevices = [{ deviceId: 'mike', managedWorkspaces: [{}] }];
    const pending = createDeferred<any>();
    requestRuntimeApiMock.mockReturnValue(pending.promise);
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, {
      employeeScope: { deviceId: 'mike' },
    });
    await Promise.resolve();
    await Promise.resolve();
    mockedHeaderDeviceId = 'miki';
    pending.resolve({ ok: true, json: async () => makeChatResponse('old-employee-chat') });
    expect(await load).toEqual({ success: false, skipped: true });
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
    expect(reconcileHistorySummariesMock).not.toHaveBeenCalled();
  });

  it('does not let a failed displaced refresh clear the newer query loading state', async () => {
    const old = createDeferred<any>();
    const current = createDeferred<any>();
    fetchJsonMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const first = useSessionHistoryStore.getState().loadRecentConversations(10);
    const refreshed = useSessionHistoryStore.getState().loadRecentConversations(20, 'agent-1', 0);
    old.reject(new Error('Old transport failure'));
    await first;
    expect(useSessionHistoryStore.getState().loading).toBe(true);
    current.resolve(makeChatResponse('fresh-chat'));
    await refreshed;
    expect(useSessionHistoryStore.getState()).toMatchObject({ loading: false });
    expect(useSessionHistoryStore.getState().summaries[0].id).toBe('fresh-chat');
  });

  it('clears old employee rows and ignores a late previous-employee response', async () => {
    mockedAccountAuthenticated = true;
    mockedAccountDevices = [
      { deviceId: 'mike', managedWorkspaces: [{  }] },
      { deviceId: 'miki', managedWorkspaces: [{  }] },
    ];
    const old = createDeferred<any>();
    requestRuntimeApiMock.mockImplementation(async options => {
      if (options.query.deviceId === 'mike') return old.promise;
      return { ok: true, json: async () => makeChatResponse('miki-chat') };
    });
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const previous = useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, {
      employeeScope: { deviceId: 'mike',  },
    });
    await Promise.resolve();
    await Promise.resolve();
    const current = useSessionHistoryStore.getState().loadRecentConversations(10, undefined, 0, {
      employeeScope: { deviceId: 'miki',  },
    });
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
    await current;
    old.resolve({ ok: true, json: async () => makeChatResponse('mike-chat') });
    await previous;
    expect(useSessionHistoryStore.getState().summaries.map(row => row.id)).toEqual(['miki-chat']);
  });

  it('loads recent chats on workspace-scoped remote chat routes', async () => {
    fetchJsonMock.mockResolvedValue(makeChatResponse('workspace-scoped-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    window.history.replaceState(null, '', '/employees/device-1/chats');
    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(fetchJsonMock.mock.calls[0]?.[1]).toContain('agentId=agent-1');
    expect(fetchJsonMock.mock.calls[0]?.[1]).not.toContain('remoteAuthUserEmail=');
    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'workspace-scoped-chat',
    ]);
  });

  it('adds the user email only when the caller requests a chats-only-from-you query', async () => {
    fetchJsonMock.mockResolvedValue(makeChatResponse('user-filtered-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    await useSessionHistoryStore.getState().loadRecentConversations(10, 'agent-1', 0, {
      force: true,
      remoteAuthUserEmail: ' Allen@Example.com ',
    });

    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(fetchJsonMock.mock.calls[0]?.[1]).toContain('remoteAuthUserEmail=allen%40example.com');
  });

  it('loads workspace recents when remote scope auth is ready before public auth', async () => {
    mockedRemoteAccessAuthReady = false;
    mockedRemoteScopeAuthReady = true;
    fetchJsonMock.mockResolvedValue(makeChatResponse('remote-scope-auth-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    window.history.replaceState(null, '', '/employees/device-1/chats');
    const result = await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(result).toMatchObject({ success: true });
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(fetchJsonMock.mock.calls[0]?.[1]).toContain('agentId=agent-1');
    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'remote-scope-auth-chat',
    ]);
  });

  it('does not suppress device chat recents when workspace scope is available', async () => {
    mockedDeviceId = 'device-chat';
    fetchJsonMock.mockResolvedValue(makeChatResponse('workspace-device-surface-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    window.history.replaceState(null, '', '/devices/device-chat/chats');
    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(fetchJsonMock.mock.calls[0]?.[1]).toContain('agentId=agent-1');
    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'workspace-device-surface-chat',
    ]);
  });

  it('loads recent chats on device-only chat routes without clearing existing recents', async () => {
    mockedDeviceId = 'device-only-chat';
    fetchJsonMock.mockResolvedValue(makeChatResponse('device-only-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    useSessionHistoryStore.setState({
      summaries: makeChatResponse('existing-chat').summaries as never,
      totalCount: 1,
      hasMore: false,
      loading: false,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    jest.spyOn(document, 'hasFocus').mockReturnValue(true);

    window.history.replaceState(null, '', '/devices/device-only-chat/chats');
    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(fetchJsonMock.mock.calls[0]?.[1]).toContain('agentId=agent-1');
    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'device-only-chat',
    ]);
  });

  it('ignores stale recents responses after switching remote devices', async () => {
    const oldDeviceResponse = createDeferred<ReturnType<typeof makeChatResponse>>();
    fetchJsonMock
      .mockImplementationOnce(() => oldDeviceResponse.promise)
      .mockImplementationOnce(() => Promise.resolve(makeChatResponse('new-device-chat')));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    const oldLoad = useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    window.history.replaceState(null, '', '/remote-access/devices/device-new');
    mockedDeviceId = 'device-new';
    useSessionHistoryStore.setState({
      summaries: [],
      totalCount: 0,
      hasMore: true,
      loading: false,
    });

    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'new-device-chat',
    ]);

    oldDeviceResponse.resolve(makeChatResponse('old-device-chat'));
    await oldLoad;
    expect(reconcileHistorySummariesMock).toHaveBeenCalledTimes(1);
    expect((reconcileHistorySummariesMock.mock.calls[0][0] as any[])[0].id).toBe('new-device-chat');

    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'new-device-chat',
    ]);
  });

  it('ignores stale recents responses after switching remote workspaces', async () => {
    mockedDeviceId = 'device-old';
    const oldWorkspaceResponse = createDeferred<ReturnType<typeof makeChatResponse>>();
    fetchJsonMock
      .mockImplementationOnce(() => oldWorkspaceResponse.promise)
      .mockImplementationOnce(() => Promise.resolve(makeChatResponse('new-workspace-chat')));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    const oldLoad = useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock.mock.calls[0]?.[1]).toContain('agentId=agent-1');

    mockedDeviceId = 'device-new';
    useSessionHistoryStore.setState({
      summaries: [],
      totalCount: 0,
      hasMore: true,
      loading: false,
    });

    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock.mock.calls[1]?.[1]).toContain('agentId=agent-1');
    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'new-workspace-chat',
    ]);

    oldWorkspaceResponse.resolve(makeChatResponse('old-workspace-chat'));
    await oldLoad;

    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'new-workspace-chat',
    ]);
  });

  it('coalesces overlapping refreshes even outside the short dedupe window', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const pending = createDeferred<ReturnType<typeof makeChatResponse>>();
      fetchJsonMock.mockImplementationOnce(() => pending.promise);
      const { useSessionHistoryStore } = await import('./sessionHistoryStore');
      const first = useSessionHistoryStore
        .getState()
        .loadRecentConversations(10, 'agent-1', 0, { force: true });
      clock.mockReturnValue(2000);
      const second = useSessionHistoryStore
        .getState()
        .loadRecentConversations(10, 'agent-1', 0, { force: true });
      expect(fetchJsonMock).toHaveBeenCalledTimes(1);
      expect(useSessionHistoryStore.getState().loading).toBe(true);
      pending.resolve(makeChatResponse('current-preview'));
      await Promise.all([first, second]);
      expect(useSessionHistoryStore.getState().summaries[0]?.id).toBe('current-preview');
      expect(useSessionHistoryStore.getState().loading).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('backs off repeated failed refreshes and recovers when the cooldown expires', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      fetchJsonMock
        .mockRejectedValueOnce(new Error('Device transport unavailable'))
        .mockResolvedValueOnce(makeChatResponse('recovered'));
      const { useSessionHistoryStore } = await import('./sessionHistoryStore');
      const refresh = () =>
        useSessionHistoryStore
          .getState()
          .loadRecentConversations(10, 'agent-1', 0, { force: true });
      expect(await refresh()).toEqual({ success: false });
      clock.mockReturnValue(2000);
      expect(await refresh()).toEqual({ success: false });
      expect(fetchJsonMock).toHaveBeenCalledTimes(1);
      expect(useSessionHistoryStore.getState().loading).toBe(false);
      clock.mockReturnValue(6000);
      expect(await refresh()).toEqual({ success: true });
      expect(fetchJsonMock).toHaveBeenCalledTimes(2);
      expect(useSessionHistoryStore.getState().summaries[0]?.id).toBe('recovered');
    } finally {
      clock.mockRestore();
    }
  });

  it('discards a response after a scope switch even before another load starts', async () => {
    const pending = createDeferred<ReturnType<typeof makeChatResponse>>();
    fetchJsonMock.mockImplementationOnce(() => pending.promise);
    const { useSessionHistoryStore } = await import('./sessionHistoryStore');
    const load = useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });
    mockedDeviceId = 'another-device';
    useSessionHistoryStore.setState({ summaries: [], loading: false });
    pending.resolve(makeChatResponse('old-device-chat'));
    expect(await load).toEqual({ success: false, skipped: true });
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
  });

  it('normalizes remote session metadata for hydrated recent chat previews', async () => {
    fetchJsonMock.mockResolvedValue({
      summaries: [
        {
          id: 'terminal-preview-chat',
          agentId: 'agent-1',
          agentName: 'Terminal Agent',
          title: 'Terminal session',
          startTime: '2026-06-04T01:00:00.000Z',
          lastMessageActivity: '2026-06-04T01:02:03.000Z',
          messageCount: 2,
          toolExecutionCount: 1,
          sessionContext: {
            latestTerminalFramePath: '/api/stream-frames/terminal-preview-chat/latest.png',
          },
        },
      ],
      totalCount: 1,
      hasMore: false,
    });

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    const [summary] = useSessionHistoryStore.getState().summaries;
    const hydratedSummary = summary as
      | {
          lastMessageActivity?: string;
          sessionContext?: Record<string, unknown>;
        }
      | undefined;
    expect(summary?.agentName).toBe('Terminal Agent');
    expect(summary?.lastActivity).toBe('2026-06-04T01:00:00.000Z');
    expect(hydratedSummary?.lastMessageActivity).toBe('2026-06-04T01:02:03.000Z');
    expect(hydratedSummary?.sessionContext).toMatchObject({
      recentPreviewFramePath: '/api/stream-frames/terminal-preview-chat/latest.png',
      latestTerminalFramePath: '/api/stream-frames/terminal-preview-chat/latest.png',
    });
  });
});
