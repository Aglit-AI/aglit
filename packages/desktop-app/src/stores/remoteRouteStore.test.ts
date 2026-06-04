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

import { parseRemoteRouteFromWindow } from './remoteRouteStore';

describe('parseRemoteRouteFromWindow', () => {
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
