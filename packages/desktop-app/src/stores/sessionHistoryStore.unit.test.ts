/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />

import { describe, expect, it, jest } from '@jest/globals';

const fetchJsonMock = jest.fn();

let mockedWorkspaceId: string | null = 'workspace-1';
let mockedDeviceId: string | null = 'device-1';
let mockedResolvedAgentId: string | null = 'agent-1';
let mockedDeviceOnlySurfaceRoute = false;

jest.mock('../api/runtime-api', () => ({
  getRuntimeAPI: () => ({
    fetchJson: fetchJsonMock,
    getChat: jest.fn(),
  }),
}));

jest.mock('../config/api', () => ({
  getRemoteDeviceId: () => mockedDeviceId,
  isRemoteAccessAuthReady: () => true,
  setPublicChatSessionOwnerToken: jest.fn(),
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ enabled: true }),
}));

jest.mock('../config/remote-route-paths', () => ({
  isRemoteDeviceOnlySurfaceRoutePath: () => mockedDeviceOnlySurfaceRoute,
}));

jest.mock('../utils/remoteScopedNavigation', () => ({
  getRemoteScopedReferenceIdFromUrl: () => mockedWorkspaceId,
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
      workspaceId: mockedWorkspaceId,
      deviceId: null,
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
    mockedWorkspaceId = 'workspace-1';
    mockedDeviceId = 'device-1';
    mockedResolvedAgentId = 'agent-1';
    mockedDeviceOnlySurfaceRoute = false;
    window.history.replaceState(null, '', '/remote-access/devices/device-old');
  });

  it('loads recent chats on workspace-scoped remote surface routes', async () => {
    fetchJsonMock.mockResolvedValue(makeChatResponse('workspace-scoped-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    window.history.replaceState(
      null,
      '',
      '/devices/device-1/workspaces/workspace-1/terminal'
    );
    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'workspace-scoped-chat',
    ]);
  });

  it('suppresses recent chats on device-only surface routes', async () => {
    mockedWorkspaceId = null;
    mockedDeviceOnlySurfaceRoute = true;
    fetchJsonMock.mockResolvedValue(makeChatResponse('device-only-chat'));

    const { useSessionHistoryStore } = await import('./sessionHistoryStore');

    window.history.replaceState(null, '', '/devices/device-1/terminal');
    await useSessionHistoryStore
      .getState()
      .loadRecentConversations(10, 'agent-1', 0, { force: true });

    expect(fetchJsonMock).not.toHaveBeenCalled();
    expect(useSessionHistoryStore.getState().summaries).toEqual([]);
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

    expect(useSessionHistoryStore.getState().summaries.map(summary => summary.id)).toEqual([
      'new-device-chat',
    ]);
  });
});
