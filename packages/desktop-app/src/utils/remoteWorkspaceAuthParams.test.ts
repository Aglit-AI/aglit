import { buildRemoteWorkspaceAuthQuery } from './remoteWorkspaceAuthParams';

describe('buildRemoteWorkspaceAuthQuery', () => {
  it('includes workspaceId, deviceId, and sessionId when provided', () => {
    expect(
      buildRemoteWorkspaceAuthQuery({
        workspaceId: 'aglref_workspace_123',
        deviceId: 'device_123',
        sessionId: 'session_123',
        loginToken: 'login_token_123',
        apiKey: 'sk_test_123',
        publicChatSessionId: 'public_chat_session_123',
        sessionOwnerToken: 'owner_token_123',
        auditToken: 'audit_token_123',
      })
    ).toEqual({
      workspaceId: 'aglref_workspace_123',
      deviceId: 'device_123',
      sessionId: 'session_123',
      loginToken: 'login_token_123',
      apiKey: 'sk_test_123',
      publicChatSessionId: 'public_chat_session_123',
      sessionOwnerToken: 'owner_token_123',
      auditToken: 'audit_token_123',
    });
  });

  it('omits empty values', () => {
    expect(
      buildRemoteWorkspaceAuthQuery({
        workspaceId: '  ',
        deviceId: 'device_123',
        sessionId: null,
        loginToken: ' ',
        apiKey: '',
        publicChatSessionId: ' ',
        sessionOwnerToken: '',
        auditToken: undefined,
      })
    ).toEqual({
      deviceId: 'device_123',
    });
  });
});
