import { describe, expect, it, jest } from '@jest/globals';
import { waitFor } from '@testing-library/react';
jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'test-credentials-changed',
}));

const mockGetChat = jest.fn(async () => ({
  success: true,
  conversation: {
    id: 'session-new',
    agentId: 'employee-agent',
    agentName: 'Employee',
    title: 'Existing task',
    taskId: 'task-existing',
    sessionContext: { titleSource: 'explicit' },
  },
}));
const mockExecuteTool = jest.fn(async (_options?: unknown) => ({
  success: true,
  data: {
    task: {
      id: 'task-existing',
      ticketId: 'AGLI-2712',
      chatTarget: { sessionId: 'session-new', deviceId: 'device-new', agentId: 'employee-agent' },
    },
  },
}));
jest.mock('../hooks/useToolsAPI', () => ({
  executeTool: (options: unknown) => mockExecuteTool(options),
}));
jest.mock('../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ getChat: mockGetChat }),
}));

jest.mock('../config/api', () => ({
  buildCanonicalRemoteDevicePath: (deviceId: string) => `/employees/${deviceId}`,
  buildCanonicalRemoteDeviceViewPath: (deviceId: string, page?: string) =>
    `/employees/${deviceId}${page ? `/${page}` : ''}`,
  buildRemoteAccessViewPath: (
    deviceId: string,
    options?: { page?: string; sessionId?: string | null }
  ) =>
    `/employees/${deviceId}/${options?.page === 'new-chat' || options?.page === 'chat' ? 'chats' : (options?.page ?? 'chats')}${
      options?.sessionId ? `/${options.sessionId}` : ''
    }`,
}));

import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useToastStore } from '../hooks/useToast';
import { miniChatIdentityKey, useWebChatDockStore } from '../stores/webChatDockStore';
import {
  installEmployeeChatLinkInterceptor,
  navigateEmployeeChatLink,
} from './employeeChatLinkNavigation';

describe('employee chat Markdown link click', () => {
  const chatPath = '/employees/device-new/chats/session-new';

  beforeEach(() => {
    mockGetChat.mockClear();
    mockExecuteTool.mockClear();
    useToastStore.setState({ toasts: [] });
    useWebChatDockStore.setState({
      accountScopeKey: 'authenticated-user',
      chats: [],
      chatRevealRequest: null,
    });
    window.history.replaceState(null, '', '/employees/device-old/chats/session-old');
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
      view: 'chat',
      sessionId: 'session-old',
      mode: 'text',
      agentId: null,
      sessionInitAgentId: null,
      remoteSurfaceChatOpen: false,
    });
    document.body.innerHTML = '';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('opens the exact existing chat in a dock without replacing the current route', async () => {
    const link = document.createElement('a');
    link.href = `${chatPath}`;
    const handled: boolean[] = [];
    link.addEventListener('click', event => {
      handled.push(navigateEmployeeChatLink(link.href, event));
    });
    document.body.appendChild(link);

    for (let clickCount = 1; clickCount <= 2; clickCount++) {
      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      await waitFor(() => expect(useWebChatDockStore.getState().chatRevealRequest).not.toBeNull());
      expect(window.location.pathname).toBe('/employees/device-old/chats/session-old');
      expect(useWebChatDockStore.getState().chats).toHaveLength(1);
      expect(useWebChatDockStore.getState().chats[0]).toMatchObject({
        deviceId: 'device-new',
        sessionId: 'session-new',
        agentId: 'employee-agent',
        minimized: false,
      });
      const dock = useWebChatDockStore.getState();
      expect(dock.chatRevealRequest).toEqual({
        identityKey: miniChatIdentityKey(dock.chats[0]),
      });
      dock.acknowledgeChatReveal(dock.chatRevealRequest!);
      expect(useRemoteRouteStore.getState().remoteSurfaceChatOpen).toBe(false);
    }
    expect(handled).toEqual([true, true]);
    expect(mockGetChat).toHaveBeenCalledTimes(1);
    expect(mockGetChat).toHaveBeenCalledWith(
      'session-new',
      null,
      { includeMessages: false, includeToolExecutions: false },
      'device-new',
      { revalidateAuthorization: true }
    );
  });

  it('switches to the linked employee before any chat read on a phone', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 393 });
    try {
      const event = new MouseEvent('click', { cancelable: true });
      expect(navigateEmployeeChatLink(chatPath, event)).toBe(true);
      await waitFor(() => expect(useRemoteRouteStore.getState().sessionId).toBe('session-new'));
      expect(useRemoteRouteStore.getState()).toMatchObject({
        view: 'chat',
        deviceId: 'device-new',
        sessionId: 'session-new',
        sessionInitAgentId: null,
        agentId: null,
      });
      expect(useWebChatDockStore.getState().chats).toHaveLength(0);
      expect(useWebChatDockStore.getState().chatRevealRequest).toBeNull();
      expect(mockExecuteTool).not.toHaveBeenCalled();
      expect(mockGetChat).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it.each(['task-existing', 'AGLI-2712'])(
    'navigates a phone task link before resolving %s in the authenticated destination',
    identifier => {
      const originalWidth = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 393 });
      try {
        expect(
          navigateEmployeeChatLink(
            `/employees/device-new/chats/session-new?taskId=${identifier}&mode=voice`,
            new MouseEvent('click', { cancelable: true })
          )
        ).toBe(true);
        expect(useRemoteRouteStore.getState()).toMatchObject({
          deviceId: 'device-new',
          view: 'chat',
          sessionId: identifier,
          mode: 'voice',
          agentId: null,
          sessionInitAgentId: null,
        });
        expect(mockGetChat).not.toHaveBeenCalled();
        expect(mockExecuteTool).not.toHaveBeenCalled();
        expect(useWebChatDockStore.getState().chats).toHaveLength(0);
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      }
    }
  );

  it('returns the expanded chat to its window and requests its exact reveal', () => {
    const drawer = document.createElement('aside');
    drawer.className = 'aglit-new-chat-drawer';
    drawer.scrollIntoView = jest.fn();
    document.body.appendChild(drawer);
    const chat = {
      sessionId: 'session-old',
      deviceId: 'device-old',
      agentId: 'employee-agent',
      title: 'Current task',
      participants: [],
      minimized: true,
    };
    useWebChatDockStore.setState({ chats: [chat] });
    useRemoteRouteStore.setState({
      remoteSurfaceChatOpen: true,
    });
    const event = new MouseEvent('click', { cancelable: true });
    expect(navigateEmployeeChatLink('/employees/device-old/chats/session-old', event)).toBe(true);
    expect(drawer.scrollIntoView).not.toHaveBeenCalled();
    expect(mockGetChat).not.toHaveBeenCalled();
    expect(mockExecuteTool).not.toHaveBeenCalled();
    const dock = useWebChatDockStore.getState();
    expect(dock.chats).toHaveLength(1);
    expect(dock.chats[0].minimized).toBe(false);
    expect(dock.chatRevealRequest).toEqual({
      identityKey: miniChatIdentityKey(chat),
    });
    expect(useRemoteRouteStore.getState()).toMatchObject({
      view: 'new-chat',
      sessionId: null,
      remoteSurfaceChatOpen: false,
      deviceId: 'device-old',
    });
  });

  it.each(['task-existing', 'AGLI-2712'])(
    'resolves %s to the original chat through an exact task read',
    async identifier => {
      mockGetChat.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }));
      const event = new MouseEvent('click', { cancelable: true });
      expect(navigateEmployeeChatLink(`/employees/device-new/chats/${identifier}`, event)).toBe(
        true
      );
      await waitFor(() => expect(useWebChatDockStore.getState().chats).toHaveLength(1));
      expect(useWebChatDockStore.getState().chats[0].sessionId).toBe('session-new');
      expect(mockExecuteTool).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: 'p1_task',
          args: { action: 'get', taskId: identifier },
          deviceId: 'device-new',
          persistExecution: false,
        })
      );
      expect(window.location.pathname).toBe('/employees/device-old/chats/session-old');
    }
  );

  it('does not fall back to task lookup after access denial', async () => {
    mockGetChat.mockRejectedValueOnce(Object.assign(new Error('Denied'), { status: 403 }));
    navigateEmployeeChatLink(`${chatPath}`, new MouseEvent('click', { cancelable: true }));
    await waitFor(() => expect(useToastStore.getState().toasts[0]?.message).toBe('Denied'));
    expect(mockExecuteTool).not.toHaveBeenCalled();
    expect(useWebChatDockStore.getState().chats).toHaveLength(0);
  });

  it('rejects a taskId query that conflicts with the linked session', async () => {
    mockGetChat.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }));
    navigateEmployeeChatLink(
      '/employees/device-new/chats/another-session?taskId=task-existing',
      new MouseEvent('click', { cancelable: true })
    );
    await waitFor(() =>
      expect(useToastStore.getState().toasts[0]?.message).toBe(
        'No matching existing task chat is available.'
      )
    );
    expect(useWebChatDockStore.getState().chats).toHaveLength(0);
  });

  it('does not hydrate links without an authenticated dock identity', () => {
    useWebChatDockStore.setState({ accountScopeKey: null });
    const event = new MouseEvent('click', { cancelable: true });
    navigateEmployeeChatLink(chatPath, event);
    expect(mockGetChat).not.toHaveBeenCalled();
    expect(useWebChatDockStore.getState().chats).toHaveLength(0);
  });

  it('restores a known dock from a canonical link', () => {
    useWebChatDockStore.setState({
      chats: [
        {
          sessionId: 'session-new',
          deviceId: 'device-new',
          agentId: 'employee-agent',
          title: 'Existing task',
          participants: [],
          minimized: true,
        },
      ],
    });
    const event = new MouseEvent('click', { cancelable: true });
    expect(navigateEmployeeChatLink(chatPath, event)).toBe(true);
    expect(useWebChatDockStore.getState().chats[0].minimized).toBe(false);
    expect(mockGetChat).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/employees/device-old/chats/session-old');
  });

  it('reports an unavailable chat after the authenticated read fails', async () => {
    mockGetChat.mockRejectedValueOnce(new Error('Chat unavailable'));
    const event = new MouseEvent('click', { cancelable: true });
    navigateEmployeeChatLink(chatPath, event);
    await waitFor(() =>
      expect(useToastStore.getState().toasts).toEqual([
        expect.objectContaining({ message: 'Chat unavailable', type: 'error' }),
      ])
    );
    expect(mockGetChat).toHaveBeenCalledTimes(1);
    expect(mockExecuteTool).not.toHaveBeenCalled();
    expect(useWebChatDockStore.getState().chats).toHaveLength(0);
  });

  it('leaves modified, targeted, external, and unsupported links to normal handling', () => {
    const cases = [
      { href: chatPath, options: { ctrlKey: true } },
      { href: chatPath, target: '_blank' },
      { href: 'https://other.example/employees/device-new/chats/session-new' },
      { href: `${chatPath}?unknown=1` },
      { href: `${chatPath}?fullScreen=true` },
      { href: `${chatPath}?workspaceId=legacy-workspace` },
      { href: `${chatPath}?workspace_id=legacy-workspace` },
      { href: `${chatPath}#message` },
      { href: 'http://[' },
    ];
    for (const { href, options, target } of cases) {
      const click = new MouseEvent('click', { cancelable: true, ...options });
      expect(navigateEmployeeChatLink(href, click, target)).toBe(false);
      expect(click.defaultPrevented).toBe(false);
    }
    expect(window.location.pathname).toBe('/employees/device-old/chats/session-old');
  });

  it('intercepts nested card links before their full-screen handlers and reveals the existing window', () => {
    const chat = {
      sessionId: 'session-new',
      deviceId: 'device-new',
      agentId: 'employee-agent',
      participants: [],
      minimized: true,
    };
    useWebChatDockStore.setState({ chats: [chat] });
    document.body.innerHTML = `<a href="${chatPath}" target="_self"><span>Mike says to Miki</span></a>`;
    const legacyNavigate = jest.fn();
    document.querySelector('a')!.addEventListener('click', legacyNavigate);
    const uninstall = installEmployeeChatLinkInterceptor();
    try {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      document.querySelector('span')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(legacyNavigate).not.toHaveBeenCalled();
      expect(useWebChatDockStore.getState().chats[0].minimized).toBe(false);
      expect(useWebChatDockStore.getState().chatRevealRequest).toEqual({
        identityKey: miniChatIdentityKey(chat),
      });
      expect(window.location.pathname).toBe('/employees/device-old/chats/session-old');
    } finally {
      uninstall();
    }
    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    document.querySelector('span')!.dispatchEvent(modified);
    expect(legacyNavigate).toHaveBeenCalledTimes(1);
  });
});
