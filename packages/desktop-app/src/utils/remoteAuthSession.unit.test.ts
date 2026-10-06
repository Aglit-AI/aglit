import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { getRemotePublicApiAuthHeaders } from '../config/api';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { logoutRemoteAuthSession } from './remoteAuthSession';

const mockInvoke = jest.fn();
jest.mock('@aglit-ai/public-api-client', () => ({
  createPublicApiClient: jest.fn(() => ({ invoke: mockInvoke })),
}));
jest.mock('../config/api', () => ({
  clearPublicChatAuthSessionId: jest.fn(),
  clearPublicChatSessionOwnerToken: jest.fn(),
  clearPublicRuntimeApiKey: jest.fn(),
  getRemotePublicApiAuthHeaders: jest.fn(),
}));
jest.mock('./symmetricCrypto', () => ({
  deleteApiKey: jest.fn(async () => undefined),
}));

describe('logoutRemoteAuthSession', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInvoke.mockReset().mockResolvedValue({ success: true });
    (getRemotePublicApiAuthHeaders as jest.Mock).mockReturnValue({
      Authorization: 'Bearer test-user-token',
    });
    delete (window as any).__AGLIT_REMOTE_USER_TOKEN__;
  });

  it('invalidates optimistic remote authentication state', async () => {
    const remoteScope = useRemoteScopeStore.getState();
    remoteScope.setRuntime({ enabled: true, authReady: true });
    remoteScope.applyContext({
      authenticatedEmail: 'person@example.com',
      workspaceId: 'workspace-a',
      deviceId: 'device-a',
    });

    expect(useRemoteScopeStore.getState().authReady).toBe(true);
    expect(useRemoteScopeStore.getState().activeContext).not.toBeNull();

    await logoutRemoteAuthSession({});

    expect(useRemoteScopeStore.getState().authReady).toBe(false);
    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
  });

  it('logs out the authenticated public user before discarding their browser token', async () => {
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-user-token';
    mockInvoke.mockImplementationOnce(async () => {
      expect((window as any).__AGLIT_REMOTE_USER_TOKEN__).toBe('test-user-token');
      return { success: true };
    });

    await logoutRemoteAuthSession({ includeUserOauth: true });

    expect(createPublicApiClient).toHaveBeenCalledWith({
      baseUrl: window.location.origin,
      credentials: 'include',
    });
    expect(mockInvoke).toHaveBeenCalledWith(
      '/users/me/logout',
      {},
      {
        headers: { Authorization: 'Bearer test-user-token' },
      }
    );
    expect((window as any).__AGLIT_REMOTE_USER_TOKEN__).toBeUndefined();
  });

  it('keeps remote-only sign-out from logging out an unrelated account', async () => {
    await logoutRemoteAuthSession({ includeUserOauth: false });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('clears local authentication even when account logout cannot reach the server', async () => {
    const remoteScope = useRemoteScopeStore.getState();
    remoteScope.setRuntime({ enabled: true, authReady: true });
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-user-token';
    mockInvoke.mockRejectedValueOnce(new Error('Network unavailable'));

    await logoutRemoteAuthSession({ includeUserOauth: true });

    expect(useRemoteScopeStore.getState().authReady).toBe(false);
    expect((window as any).__AGLIT_REMOTE_USER_TOKEN__).toBeUndefined();
  });
});
