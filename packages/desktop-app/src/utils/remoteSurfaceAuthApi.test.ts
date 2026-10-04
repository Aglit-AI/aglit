const requestEndpointMock = jest.fn();

jest.mock('../api/runtime-api', () => ({
  runtimeAPI: {
    requestEndpoint: (...args: unknown[]) => requestEndpointMock(...args),
  },
}));

jest.mock('../config/api', () => ({
  getRemoteSessionClientId: () => 'client-1',
  getRemoteSessionToken: () => null,
  getRemotePublicApiAuthHeaders: () => ({}),
}));

import { authenticateRemoteSurface, checkRemoteSurfaceAuth } from './remoteSurfaceAuthApi';

describe('remoteSurfaceAuthApi timeout', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    requestEndpointMock.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('aborts once with an explicit timeout reason', async () => {
    requestEndpointMock.mockImplementation(
      (_endpoint: unknown, options: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          });
        })
    );

    const request = authenticateRemoteSurface({
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
    });
    const rejection = expect(request).rejects.toMatchObject({
      name: 'TimeoutError',
      message: 'Remote authentication timed out after 30000ms.',
    });
    await jest.advanceTimersByTimeAsync(30_000);

    await rejection;
    expect(requestEndpointMock).toHaveBeenCalledTimes(1);
  });
});

describe('explicit cross-team auth scope', () => {
  beforeEach(() => requestEndpointMock.mockReset());
  it.each([checkRemoteSurfaceAuth, authenticateRemoteSurface])(
    'forwards the recent chat source device and team through the auth endpoint',
    async request => {
      requestEndpointMock.mockResolvedValue({ authenticated: true });
      await request({ deviceId: 'mike', workspaceId: 'other-team' });
      expect(requestEndpointMock.mock.calls[0][1].query).toEqual({
        deviceId: 'mike',
        workspaceId: 'other-team',
      });
    }
  );
  it('returns an authorization denial rather than treating explicit scope as a grant', async () => {
    requestEndpointMock.mockRejectedValue(
      Object.assign(new Error('Forbidden'), { status: 403, body: { authenticated: false } })
    );
    await expect(
      checkRemoteSurfaceAuth({ deviceId: 'mike', workspaceId: 'private-team' })
    ).resolves.toMatchObject({ ok: false, status: 403, payload: { authenticated: false } });
  });
});

import { buildRecentChatSourceHref } from '../components/sidebar/remoteSidebarRouting';
import { parseRemoteRouteFromWindow } from '../stores/remoteRouteStore';
import { resolveRemoteWorkspaceAuthReference } from '../hooks/remoteDeviceWorkspaceSelection';

it('authenticates the source team when a recent link is reopened on a different employee', async () => {
  requestEndpointMock.mockReset().mockResolvedValue({ authenticated: true });
  const href = buildRecentChatSourceHref({
    id: '257aa601-bbf8-4797-9797-62650e8a09cd',
    sessionContext: { deviceId: '17c125cde5b5f413', workspaceId: 'mike-other-team' },
  });
  window.history.replaceState({}, '', href!);
  const restoredRoute = parseRemoteRouteFromWindow();
  const workspaceId = resolveRemoteWorkspaceAuthReference(
    restoredRoute.workspaceId,
    'milly-default-team',
    true
  );
  await checkRemoteSurfaceAuth({ deviceId: restoredRoute.deviceId, workspaceId });
  await authenticateRemoteSurface({ deviceId: restoredRoute.deviceId, workspaceId });
  expect(restoredRoute.sessionId).toBe('257aa601-bbf8-4797-9797-62650e8a09cd');
  for (const [, options] of requestEndpointMock.mock.calls) {
    expect(options.query).toEqual({ deviceId: '17c125cde5b5f413', workspaceId: 'mike-other-team' });
  }
});
