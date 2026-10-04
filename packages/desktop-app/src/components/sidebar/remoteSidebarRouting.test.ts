import { resolveRemoteSidebarDeviceId } from './remoteSidebarRouting';

describe('resolveRemoteSidebarDeviceId', () => {
  it('keeps console navigation on the device in the live route when header state is stale', () => {
    expect(resolveRemoteSidebarDeviceId('route-device', 'stale-header-device')).toBe(
      'route-device'
    );
  });

  it('falls back to the selected header device before a scoped route is available', () => {
    expect(resolveRemoteSidebarDeviceId(null, ' header-device ')).toBe('header-device');
  });

  it('ignores empty device identifiers', () => {
    expect(resolveRemoteSidebarDeviceId('  ', '')).toBeNull();
  });
});

import { resolveRecentChatSourceScope } from './remoteSidebarRouting';
it('opens global recents using persisted source device and workspace', () => {
  expect(resolveRecentChatSourceScope({ deviceId: ' mike ', workspaceId: ' squad ' })).toEqual({
    deviceId: 'mike',
    workspaceId: 'squad',
  });
  expect(resolveRecentChatSourceScope(undefined)).toEqual({});
});

import { buildRecentChatSourceHref } from './remoteSidebarRouting';
it('keeps the source team on recent chat links opened in another tab', () => {
  const href = buildRecentChatSourceHref({
    id: ' saved ',
    sessionContext: { deviceId: 'mike', workspaceId: 'other team' },
  });
  const url = new URL(href!, 'https://console.aglit.ai');
  expect(url.pathname).toBe('/employees/mike/chats/saved');
  expect(url.searchParams.get('workspaceId')).toBe('other team');
  expect(url.searchParams.has('agentId')).toBe(false);
  expect(buildRecentChatSourceHref({ id: 'saved' })).toBeUndefined();
});
