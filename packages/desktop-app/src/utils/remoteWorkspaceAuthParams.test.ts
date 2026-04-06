import { buildRemoteWorkspaceAuthQuery } from './remoteWorkspaceAuthParams';

describe('buildRemoteWorkspaceAuthQuery', () => {
  it('includes workspaceId, deviceId, and sessionId when provided', () => {
    expect(
      buildRemoteWorkspaceAuthQuery({
        workspaceId: 'aglref_workspace_123',
        deviceId: 'device_123',
        sessionId: 'session_123',
      })
    ).toEqual({
      workspaceId: 'aglref_workspace_123',
      deviceId: 'device_123',
      sessionId: 'session_123',
    });
  });

  it('omits empty values', () => {
    expect(
      buildRemoteWorkspaceAuthQuery({
        workspaceId: '  ',
        deviceId: 'device_123',
        sessionId: null,
      })
    ).toEqual({
      deviceId: 'device_123',
    });
  });
});
