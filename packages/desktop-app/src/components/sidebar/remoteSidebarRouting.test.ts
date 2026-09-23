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
