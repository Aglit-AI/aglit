/** @jest-environment jsdom */
import React from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react';

import { RemoteWorkspaceHeader } from '../components/aglit/RemoteWorkspaceHeader';

const load = jest.fn().mockResolvedValue({ success: true });
let bootstrap: any;
let scope: any;
let route: any;
let employee: 'all' | 'selected';
let remote = true;
jest.mock('../stores/sessionHistoryStore', () => ({
  useSessionHistoryStore: (select: any) => select({ loadRecentConversations: load }),
}));
jest.mock('../stores/remoteBootstrapStore', () => ({
  useRemoteBootstrapStore: (select: any) => select(bootstrap),
}));
jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: Object.assign((select: any) => select(scope), {
    getState: () => scope,
    subscribe: () => () => undefined,
  }),
}));
jest.mock('../stores/remoteRouteStore', () => ({
  useRemoteRouteStore: (select: any) => select(route),
}));
jest.mock('../config/remote-runtime', () => ({ getRemoteRuntime: () => ({ enabled: remote }) }));
jest.mock('../config/api', () => ({ isRemoteAccessAuthReady: () => false }));
jest.mock('./useRecentChatFilters', () => ({
  useRecentChatFilters: () => ({ filters: { employee } }),
}));
jest.mock('../stores/agentConfigStore', () => ({
  useAgentConfigStore: (select: any) => select({ isOpen: false, close: jest.fn() }),
}));
jest.mock('../stores/settingsStore', () => ({
  useSettingsStore: (select: any) =>
    select({ isOpen: false, openSettings: jest.fn(), closeSettings: jest.fn() }),
}));
jest.mock('../components/aglit/UpgradeToProButton', () => ({ UpgradeToProButton: () => null }));
jest.mock('../components/settings/SettingsDialog', () => ({ SettingsDialog: () => null }));
jest.mock('../components/chat/dialog/AgentMemoryDialog', () => ({ AgentMemoryDialog: () => null }));
jest.mock('../components/aglit/EmployeeStreamThumbnail', () => ({
  EmployeeDesktopPreviewPrefetch: () => null,
}));
jest.mock('../components/AnchoredMenu', () => ({
  AnchoredMenu: ({ isOpen, children }: any) => (isOpen ? children : null),
}));

function Header({
  enabled = true,
  device,
  open = false,
}: {
  enabled?: boolean;
  device?: string;
  open?: boolean;
}) {
  return (
    <RemoteWorkspaceHeader
      selector={<span>Employee</span>}
      chatsOpen={open}
      showChatToggle={enabled}
      recentChatDeviceId={device}
      chatsPanel={<span>History</span>}
      onToggleChats={() => undefined}
      chatMode="new"
    />
  );
}

describe('background Recent Chats preload', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    load.mockClear();
    load.mockResolvedValue({ success: true });
    bootstrap = {
      remoteAccountLabel: 'allen@aglit.ai',
      remoteAuthenticated: true,
      remoteAuthResolved: true,
      remoteRuntimeAuthReady: false,
      remoteHeaderDevices: [{ deviceId: 'mike' }, { deviceId: 'miki' }],
    };
    scope = { authReady: false, deviceId: null };
    route = { deviceId: null };
    employee = 'selected';
    remote = true;
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => act(() => root.unmount()));
  const render = (props: React.ComponentProps<typeof Header> = {}) =>
    act(() => root.render(<Header {...props} />));

  it('waits for authentication then warms while the dialog is absent', () => {
    render({ device: 'mike' });
    expect(load).not.toHaveBeenCalled();
    scope.authReady = true;
    render({ device: 'mike' });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(load).toHaveBeenCalledWith(10, undefined, 0, { employeeScope: { deviceId: 'mike' } });
    render({ device: 'mike', open: true });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not widen selected scope while the employee is unresolved', () => {
    scope.authReady = true;
    render();
    expect(load).not.toHaveBeenCalled();
    route.deviceId = 'miki';
    render();
    expect(load).toHaveBeenCalledWith(10, undefined, 0, { employeeScope: { deviceId: 'miki' } });
  });

  it('does not prefetch authenticated inventory before account authentication resolves', () => {
    scope.authReady = true;
    bootstrap.remoteAuthenticated = false;
    render({ device: 'mike' });
    expect(load).not.toHaveBeenCalled();
    bootstrap.remoteAuthenticated = true;
    bootstrap.remoteAuthResolved = false;
    render({ device: 'mike' });
    expect(load).not.toHaveBeenCalled();
    bootstrap.remoteAuthResolved = true;
    render({ device: 'mike' });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('warms the newly selected employee and account with matching inputs', () => {
    scope.authReady = true;
    render({ device: 'mike' });
    render({ device: 'miki' });
    expect(load.mock.calls.map(call => call[3])).toEqual([
      { employeeScope: { deviceId: 'mike' } },
      { employeeScope: { deviceId: 'miki' } },
    ]);
    bootstrap.remoteAccountLabel = '';
    render({ device: 'miki' });
    expect(load).toHaveBeenCalledTimes(2);
    bootstrap.remoteAccountLabel = 'another@aglit.ai';
    render({ device: 'miki' });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('honors the all-employee preference and disabled header', () => {
    scope.authReady = true;
    employee = 'all';
    render({ enabled: false });
    expect(load).not.toHaveBeenCalled();
    render();
    expect(load).toHaveBeenCalledWith(10, undefined, 0, {});
    employee = 'selected';
    render({ device: 'mike' });
    expect(load).toHaveBeenLastCalledWith(10, undefined, 0, {
      employeeScope: { deviceId: 'mike' },
    });
  });

  it('does not retry a failed preload on dialog toggles or ordinary rerenders', async () => {
    scope.authReady = true;
    load.mockResolvedValue({ success: false });
    render({ device: 'mike' });
    await act(async () => {
      await Promise.resolve();
    });
    render({ device: 'mike', open: true });
    render({ device: 'mike', open: false });
    expect(load).toHaveBeenCalledTimes(1);
  });
});
