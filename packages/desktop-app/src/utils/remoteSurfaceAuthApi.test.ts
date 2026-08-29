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

import { authenticateRemoteSurface } from './remoteSurfaceAuthApi';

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
