import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../config/remote-route-paths', () => ({
  matchRemoteRoute: () => ({
    matched: false,
    routeId: null,
    page: 'new-chat',
    sessionId: null,
    deviceId: null,
    workspaceId: null,
  }),
}));

jest.mock('../config/api', () => ({
  buildCanonicalRemoteDevicePath: (deviceId: string) => `/devices/${deviceId}`,
  buildCanonicalRemoteDeviceViewPath: (deviceId: string, page?: string) =>
    `/devices/${deviceId}${page ? `/${page}` : ''}`,
  buildRemoteAccessViewPath: (
    deviceId: string,
    workspaceId: string,
    options?: { page?: string; sessionId?: string | null }
  ) =>
    `/devices/${deviceId}/workspaces/${workspaceId}/${options?.page ?? 'chats'}${
      options?.sessionId ? `/${options.sessionId}` : ''
    }`,
}));

import { REMOTE_ROUTE_CHANGED_EVENT } from '@aglit-ai/types';

import { parseRemoteRouteFromWindow, useRemoteRouteStore } from './remoteRouteStore';

describe('parseRemoteRouteFromWindow', () => {
  afterEach(() => {
    delete (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__;
    window.localStorage.removeItem('aglit.mobile.remote-route.v1');
  });

  it('keeps an explicit new-chat landing instead of the last stored mobile chat', () => {
    (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ = true;
    window.localStorage.setItem(
      'aglit.mobile.remote-route.v1',
      JSON.stringify({
        version: 1,
        route: {
          deviceId: 'device-1',
          workspaceId: 'workspace-1',
          view: 'chat',
          sessionId: 'old-session',
          mode: 'text',
          agentId: 'agent-old',
        },
      })
    );
    window.history.replaceState(
      null,
      '',
      '/remote-access?workspaceId=workspace-1&deviceId=device-1&view=new-chat'
    );

    expect(parseRemoteRouteFromWindow()).toMatchObject({
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      view: 'new-chat',
      sessionId: null,
    });
  });

  it('maps query-form remote-access computer URLs to the computer view', () => {
    window.history.replaceState(
      null,
      '',
      '/remote-access?workspaceId=aglref_workspace_123&deviceId=vm-device%3Aaglit.ai%3Ademo_mac&surface=computer&view=computer'
    );

    expect(parseRemoteRouteFromWindow()).toMatchObject({
      deviceId: 'vm-device:aglit.ai:demo_mac',
      workspaceId: 'workspace_123',
      view: 'computer',
      sessionId: null,
      mode: 'text',
    });
  });
});

describe('useRemoteRouteStore', () => {
  it('keeps global Tasks navigation on the canonical /tasks route', () => {
    window.history.replaceState(null, '', '/home');
    useRemoteRouteStore.setState({
      deviceId: null,
      workspaceId: null,
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
      sessionInitAgentId: null,
      remoteSurfaceChatOpen: false,
    });

    useRemoteRouteStore.getState().replaceRoute({ view: 'tasks' });

    expect(window.location.pathname).toBe('/tasks');
    expect(useRemoteRouteStore.getState().view).toBe('tasks');
  });

  it('preserves the remote surface chat overlay when a stream route gets a new session id', () => {
    useRemoteRouteStore.setState({
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      view: 'computer',
      sessionId: 'session-1',
      mode: 'text',
      agentId: null,
      sessionInitAgentId: null,
      remoteSurfaceChatOpen: false,
    });
    useRemoteRouteStore.getState().setRemoteSurfaceChatOpen(true);

    useRemoteRouteStore.getState().replaceRoute({ sessionId: 'session-2' });

    expect(useRemoteRouteStore.getState().remoteSurfaceChatOpen).toBe(true);
  });

  it('clears stale session init agent when hydrating a different remote desktop scope', () => {
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
      workspaceId: 'workspace-old',
      view: 'computer',
      sessionId: 'session-old',
      mode: 'text',
      agentId: 'agent-old',
      sessionInitAgentId: 'agent-old',
      remoteSurfaceChatOpen: false,
    });

    window.history.replaceState(
      null,
      '',
      '/remote-access?workspaceId=workspace-new&deviceId=device-new&surface=computer'
    );
    useRemoteRouteStore.getState().hydrateFromLocation();

    expect(useRemoteRouteStore.getState()).toMatchObject({
      deviceId: 'device-new',
      workspaceId: 'workspace-new',
      view: 'computer',
      sessionInitAgentId: null,
    });
  });

  it('uses an explicit route agent instead of a stale preserved session init agent', () => {
    useRemoteRouteStore.setState({
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
      sessionInitAgentId: 'thrshld-ai-lucas-agent',
      remoteSurfaceChatOpen: false,
    });

    window.history.replaceState(
      null,
      '',
      '/remote-access?workspaceId=workspace-1&deviceId=device-1&view=new-chat&agentId=thrshld-ai-iris-agent'
    );
    useRemoteRouteStore.getState().hydrateFromLocation();

    expect(useRemoteRouteStore.getState()).toMatchObject({
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      view: 'new-chat',
      agentId: 'thrshld-ai-iris-agent',
      sessionInitAgentId: 'thrshld-ai-iris-agent',
    });
  });

  it('clears the previous launch agent when device routing explicitly resets it', () => {
    window.history.replaceState(
      null,
      '',
      '/devices/device-old/workspaces/workspace-old/chats?agentId=agent-old'
    );
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
      workspaceId: 'workspace-old',
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: 'agent-old',
      sessionInitAgentId: 'agent-old',
      remoteSurfaceChatOpen: false,
    });

    useRemoteRouteStore.getState().pushRoute({
      deviceId: 'device-new',
      workspaceId: null,
      view: 'new-chat',
      sessionId: null,
      agentId: null,
      sessionInitAgentId: null,
    });

    expect(useRemoteRouteStore.getState()).toMatchObject({
      deviceId: 'device-new',
      workspaceId: null,
      agentId: null,
      sessionInitAgentId: null,
    });
    const routedUrl = new URL(window.location.href);
    expect(routedUrl.pathname).toBe('/devices/device-new/chats');
    expect(routedUrl.searchParams.has('agentId')).toBe(false);
    expect(routedUrl.searchParams.has('sessionInitAgentId')).toBe(false);
  });

  it('serializes the selected employee so reload hydration preserves it', () => {
    window.history.replaceState(
      null,
      '',
      '/devices/device-1/workspaces/workspace-1/chats?client=mobile'
    );
    useRemoteRouteStore.setState({
      deviceId: 'device-1',
      workspaceId: 'workspace-1',
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
      sessionInitAgentId: null,
      remoteSurfaceChatOpen: false,
    });

    useRemoteRouteStore.getState().replaceRoute({
      agentId: 'aglit-agle-agent',
      sessionInitAgentId: 'aglit-agle-agent',
    });

    expect(new URL(window.location.href).searchParams.get('agentId')).toBe('aglit-agle-agent');
    expect(parseRemoteRouteFromWindow()).toMatchObject({
      agentId: 'aglit-agle-agent',
      sessionInitAgentId: null,
    });
  });

  it('emits one exact normalized identity event after an employee route change', () => {
    window.history.replaceState(null, '', '/devices/device-old/workspaces/workspace-old/chats');
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
      workspaceId: 'workspace-old',
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: 'agent-old',
      sessionInitAgentId: 'agent-old',
      remoteSurfaceChatOpen: false,
    });
    const listener = jest.fn();
    window.addEventListener(REMOTE_ROUTE_CHANGED_EVENT, listener);

    useRemoteRouteStore.getState().pushRoute({
      deviceId: 'device-new',
      workspaceId: 'workspace-new',
      sessionId: null,
      agentId: null,
      sessionInitAgentId: null,
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      navigation: 'push',
      route: {
        deviceId: 'device-new',
        workspaceId: 'workspace-new',
        view: 'new-chat',
        sessionId: null,
        mode: 'text',
        agentId: null,
        sessionInitAgentId: null,
      },
    });
    expect(window.location.pathname).toBe('/devices/device-new/workspaces/workspace-new/new-chat');

    useRemoteRouteStore.getState().pushRoute({ deviceId: 'device-new' });
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(REMOTE_ROUTE_CHANGED_EVENT, listener);
  });
});
