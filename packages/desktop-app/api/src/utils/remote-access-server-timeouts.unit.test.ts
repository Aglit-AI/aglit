import {
  REMOTE_ACCESS_KEEP_ALIVE_TIMEOUT_MS,
  configureRemoteAccessServerTimeouts,
} from './remote-access-server-timeouts';

describe('remote access server timeouts', () => {
  it('keeps active streams unlimited but expires idle keep-alive sockets', () => {
    const server = {
      timeout: 12_000,
      requestTimeout: 15_000,
      keepAliveTimeout: 0,
    };

    configureRemoteAccessServerTimeouts(server);

    expect(server).toEqual({
      timeout: 0,
      requestTimeout: 0,
      keepAliveTimeout: REMOTE_ACCESS_KEEP_ALIVE_TIMEOUT_MS,
    });
    expect(server.keepAliveTimeout).toBeGreaterThan(0);
  });
});
