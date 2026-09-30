import http from 'node:http';

/**
 * This hop is localhost, so opening a socket is cheap. Do not retain idle sockets:
 * a backend can close one while Electron's event loop is busy, then a queued tool
 * mutation gets sent on that stale socket before its close event is processed.
 * Keep bounded concurrency and allow active streams/approval waits to finish.
 */
export function createGenerationProxyAgent(maxSockets: number): http.Agent {
  return new http.Agent({ keepAlive: false, maxSockets });
}
