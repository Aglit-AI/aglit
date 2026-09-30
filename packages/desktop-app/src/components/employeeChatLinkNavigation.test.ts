import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../config/api', () => ({
  buildCanonicalRemoteDevicePath: (deviceId: string) => `/employees/${deviceId}`,
  buildCanonicalRemoteDeviceViewPath: (deviceId: string, page?: string) =>
    `/employees/${deviceId}${page ? `/${page}` : ''}`,
  buildRemoteAccessViewPath: (
    deviceId: string,
    _workspaceId: string,
    options?: { page?: string; sessionId?: string | null }
  ) =>
    `/employees/${deviceId}/${options?.page === 'new-chat' || options?.page === 'chat' ? 'chats' : (options?.page ?? 'chats')}${
      options?.sessionId ? `/${options.sessionId}` : ''
    }`,
}));

import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { navigateEmployeeChatLink } from './employeeChatLinkNavigation';

describe('employee chat Markdown link click', () => {
  const chatPath = '/employees/device-new/chats/session-new';

  beforeEach(() => {
    window.history.replaceState(null, '', '/employees/device-old/chats/session-old');
    useRemoteRouteStore.setState({
      deviceId: 'device-old',
      workspaceId: null,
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

  it('routes a native click to the exact chat and reveals it again on repeated clicks', () => {
    const drawer = document.createElement('aside');
    drawer.className = 'aglit-new-chat-drawer';
    const scrollIntoView = jest.fn();
    drawer.scrollIntoView = scrollIntoView;
    document.body.appendChild(drawer);
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      callback(0);
      return 1;
    });

    const link = document.createElement('a');
    link.href = `${chatPath}?workspaceId=workspace-new`;
    const handled: boolean[] = [];
    link.addEventListener('click', event => {
      handled.push(navigateEmployeeChatLink(link.href, event));
    });
    document.body.appendChild(link);

    for (let clickCount = 1; clickCount <= 2; clickCount++) {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(window.location.pathname).toBe(chatPath);
      expect(useRemoteRouteStore.getState()).toMatchObject({
        deviceId: 'device-new',
        workspaceId: 'workspace-new',
        sessionId: 'session-new',
        view: 'chat',
      });
      expect(scrollIntoView).toHaveBeenCalledTimes(clickCount);
    }
    expect(handled).toEqual([true, true]);
  });

  it('leaves modified, targeted, external, and unsupported links to normal handling', () => {
    const cases = [
      { href: chatPath, options: { ctrlKey: true } },
      { href: chatPath, target: '_blank' },
      { href: 'https://other.example/employees/device-new/chats/session-new' },
      { href: `${chatPath}?unknown=1` },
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
});