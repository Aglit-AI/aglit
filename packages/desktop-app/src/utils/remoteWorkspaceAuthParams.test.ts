import { buildRemoteWorkspaceAuthQuery } from './remoteWorkspaceAuthParams';

describe('buildRemoteWorkspaceAuthQuery', () => {
  it('builds workspace-scoped auth query params', () => {
    expect(
      buildRemoteWorkspaceAuthQuery({
        workspaceId: 'workspace_123',
        deviceId: 'device_123',
        loginToken: 'login_token_123',
      })
    ).toEqual({
      workspaceId: 'workspace_123',
      deviceId: 'device_123',
      loginToken: 'login_token_123',
    });
  });

  it('omits empty values', () => {
    expect(
      buildRemoteWorkspaceAuthQuery({
        workspaceId: '  ',
        deviceId: 'device_123',
        loginToken: ' ',
      })
    ).toEqual({
      deviceId: 'device_123',
    });
  });
});
