import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../config/api', () => ({
  buildCanonicalRemoteDevicePath: (deviceId: string) => `/employees/${deviceId}`,
  buildCanonicalRemoteDeviceViewPath: (deviceId: string, page?: string) =>
    `/employees/${deviceId}${page ? `/${page}` : ''}`,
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
      "/remote-access?deviceId=device-1&view=new-chat"
    );

    expect(parseRemoteRouteFromWindow()).toMatchObject({
      deviceId: 'device-1',
      view: 'new-chat',
      sessionId: null,
    });
  });

  it('maps query-form remote-access computer URLs to the computer view', () => {
    window.history.replaceState(
      null,
      '',
      "/remote-access?deviceId=vm-device%3Aaglit.ai%3Ademo_mac&surface=computer&view=computer"
    );

    expect(parseRemoteRouteFromWindow()).toMatchObject({
      deviceId: 'vm-device:aglit.ai:demo_mac',
      view: 'computer',
      sessionId: null,
      mode: 'text',
    });
  });
});

describe('useRemoteRouteStore', () => {
  it('keeps audit mode on the same chat and clears it when navigating away', () => {
    window.history.replaceState(
      null,
      '',
      '/employees/device-1/chats/session-1?agentId=agent-1&audit=1&loginToken=secret'
    );
    useRemoteRouteStore.setState({
      deviceId: 'device-1',
      view: 'chat',
      sessionId: 'session-1',
      mode: 'text',
      agentId: 'agent-1',
      sessionInitAgentId: null,
      remoteSurfaceChatOpen: false,
    });

    useRemoteRouteStore.getState().replaceRoute({ view: 'chat', sessionId: 'session-1' });
    expect(window.location.pathname).toBe('/employees/device-1/chats/session-1');
    expect(window.location.search).toBe('?audit=1');

    useRemoteRouteStore.getState().pushRoute({ view: 'new-chat', sessionId: null });
    expect(window.location.search).not.toContain('audit=');
  });

  it('keeps global Tasks navigation on the canonical /tasks route', () => {
    window.history.replaceState(null, '', '/home');
    useRemoteRouteStore.setState({
      deviceId: null,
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
      "/remote-access?deviceId=device-new&surface=computer"
    );
    useRemoteRouteStore.getState().hydrateFromLocation();

    expect(useRemoteRouteStore.getState()).toMatchObject({
      deviceId: 'device-new',
      view: 'computer',
      sessionInitAgentId: null,
    });
  });

  it('uses an explicit route agent instead of a stale preserved session init agent', () => {
    useRemoteRouteStore.setState({
      deviceId: 'device-1',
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
      "/remote-access?deviceId=device-1&view=new-chat&agentId=thrshld-ai-iris-agent"
    );
    useRemoteRouteStore.getState().hydrateFromLocation();

    expect(useRemoteRouteStore.getState()).toMatchObject({
      deviceId: 'device-1',
      view: 'new-chat',
      agentId: 'thrshld-ai-iris-agent',
      sessionInitAgentId: 'thrshld-ai-iris-agent',
    });
  });

  it('clears the previous launch agent when device routing explicitly resets it', () => {
    window.history.replaceState(null, '', '/employees/device-old/chats?agentId=agent-old');
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: 'agent-old',
      sessionInitAgentId: 'agent-old',
      remoteSurfaceChatOpen: false,
    });

    useRemoteRouteStore.getState().pushRoute({
      deviceId: 'device-new',
      view: 'new-chat',
      sessionId: null,
      agentId: null,
      sessionInitAgentId: null,
    });

    expect(useRemoteRouteStore.getState()).toMatchObject({
      deviceId: 'device-new',
      agentId: null,
      sessionInitAgentId: null,
    });
    const routedUrl = new URL(window.location.href);
    expect(routedUrl.pathname).toBe('/employees/device-new/chats');
    expect(routedUrl.searchParams.has('agentId')).toBe(false);
    expect(routedUrl.searchParams.has('sessionInitAgentId')).toBe(false);
  });

  it('keeps the employee on reload while backend authentication resolves its team', () => {
    window.history.replaceState(null, '', '/employees/6274c588cc041450/chats?client=mobile');
    useRemoteRouteStore.setState({
      deviceId: '6274c588cc041450',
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

    expect(useRemoteRouteStore.getState().agentId).toBe('aglit-agle-agent');
    expect(new URL(window.location.href).searchParams.has('agentId')).toBe(false);
    expect(parseRemoteRouteFromWindow()).toMatchObject({
      deviceId: '6274c588cc041450',
      agentId: null,
      sessionInitAgentId: null,
    });
  });

  it('emits one exact normalized identity event after an employee route change', () => {
    window.history.replaceState(null, '', '/employees/device-old/chats');
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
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
      sessionId: null,
      agentId: null,
      sessionInitAgentId: null,
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      navigation: 'push',
      route: {
        deviceId: 'device-new',
        view: 'new-chat',
        sessionId: null,
        mode: 'text',
        agentId: null,
        sessionInitAgentId: null,
      },
    });
    expect(window.location.pathname).toBe('/employees/device-new/chats');

    useRemoteRouteStore.getState().pushRoute({ deviceId: 'device-new' });
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(REMOTE_ROUTE_CHANGED_EVENT, listener);
  });
});

it('retains a cross-team recent chat identity across refresh and history restoration', () => {
  window.history.replaceState({}, '', '/employees/6ff440cb793a8849/chats');
  useRemoteRouteStore.getState().hydrateFromLocation();
  useRemoteRouteStore.getState().pushRoute({
    deviceId: '17c125cde5b5f413',
    view: 'chat',
    sessionId: '257aa601-bbf8-4797-9797-62650e8a09cd',
    agentId: 'mike-agent',
    sessionInitAgentId: 'mike-agent',
  });
  expect(parseRemoteRouteFromWindow()).toMatchObject({
    deviceId: '17c125cde5b5f413',
    sessionId: '257aa601-bbf8-4797-9797-62650e8a09cd',
    view: 'chat',
  });
  useRemoteRouteStore.getState().hydrateFromLocation();
  expect(useRemoteRouteStore.getState().deviceId).toBe('17c125cde5b5f413');
  const savedHref = window.location.href;
  const savedHistoryState = window.history.state;
  expect(new URL(savedHref).search).toBe('');
  useRemoteRouteStore.getState().pushRoute({
    deviceId: '6ff440cb793a8849',
    view: 'new-chat',
    sessionId: null,
  });
  window.history.replaceState(savedHistoryState, '', savedHref);
  useRemoteRouteStore.getState().hydrateFromLocation();
  expect(useRemoteRouteStore.getState()).toMatchObject({
    deviceId: '17c125cde5b5f413',
    sessionId: '257aa601-bbf8-4797-9797-62650e8a09cd',
  });
  expect(new URLSearchParams(window.location.search).has('agentId')).toBe(false);
});

it('leaves fresh employee links unscoped for authenticated backend resolution', () => {
  window.history.replaceState({}, '', '/employees/device-new/chats/session-new');
  expect(parseRemoteRouteFromWindow()).toMatchObject({
    deviceId: 'device-new', sessionId: 'session-new',
  });
});

it.each([
  ['/employees/device-other/chats/session-1', 'device-other', 'session-1'],
  ['/employees/device-1/chats/session-other', 'device-1', 'session-other'],
])('ignores stale history scope when the URL changes to %s', (path, deviceId, sessionId) => {
  window.history.replaceState(
    { aglitRemoteRouteScope: { deviceId: 'device-1', sessionId: 'session-1', } },
    '', path
  );
  expect(parseRemoteRouteFromWindow()).toMatchObject({ deviceId, sessionId, });
});

it('updates team scope without adding a history entry when the URL is unchanged', () => {
  window.history.replaceState({ unrelated: 'preserved' }, '', '/employees/device-1/chats');
  useRemoteRouteStore.setState({
    deviceId: 'device-1', view: 'new-chat', sessionId: null, mode: 'text',
  });
  const historyLength = window.history.length;
  useRemoteRouteStore.getState().pushRoute({ });
  expect(window.location.search).toBe('');
  expect(window.history.length).toBe(historyLength);
  expect(window.history.state.unrelated).toBe('preserved');
  expect(parseRemoteRouteFromWindow().deviceId).toBe('device-1');
});

it.each(['chat', 'new-chat', 'tasks', 'computer', 'terminal'] as const)(
  'removes legacy workspace parameters when navigating to %s',
  view => {
    window.history.replaceState({}, '', "/employees/device-1/chats/session-1");
    useRemoteRouteStore.getState().hydrateFromLocation();
    useRemoteRouteStore.getState().replaceRoute({
      view, sessionId: view === 'new-chat' || view === 'tasks' ? null : 'session-1',
    });
    expect(Object.fromEntries(new URL(window.location.href).searchParams)).toEqual(
      view === 'computer' || view === 'terminal' ? { sessionId: 'session-1' } : {}
    );
    expect(useRemoteRouteStore.getState().deviceId).toBe('device-1');
  }
);


it('keeps repeated mobile bridge refreshes from exhausting the WebKit history quota', () => {
  (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ = true;
  window.history.replaceState({}, '', '/employees/device-1/chats');
  useRemoteRouteStore.getState().hydrateFromLocation();
  const originalReplace = window.history.replaceState.bind(window.history);
  let writes = 0;
  const replace = jest.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
    if (++writes > 100) throw new DOMException('History quota exceeded', 'SecurityError');
    originalReplace(...args);
  });
  const push = jest.spyOn(window.history, 'pushState');
  try {
    for (let i = 0; i < 150; i++) {
      window.dispatchEvent(new Event('aglitMobileBridgeRuntimeUpdated'));
    }
    expect(replace).toHaveBeenCalledTimes(1);
    useRemoteRouteStore.getState().pushRoute({
      deviceId: 'device-2', view: 'chat', sessionId: 'saved-session',
      agentId: 'agent-2', sessionInitAgentId: 'agent-2',
    });
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/employees/device-2/chats/saved-session');
    for (let i = 0; i < 150; i++) {
      window.dispatchEvent(new Event('aglitMobileBridgeRuntimeUpdated'));
    }
    expect(replace).toHaveBeenCalledTimes(1);
    expect(useRemoteRouteStore.getState().sessionId).toBe('saved-session');
  } finally {
    replace.mockRestore();
    push.mockRestore();
    delete (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__;
  }
});
