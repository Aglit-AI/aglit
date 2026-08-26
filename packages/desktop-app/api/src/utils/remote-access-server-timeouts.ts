import type { Server } from 'node:http';

export const REMOTE_ACCESS_KEEP_ALIVE_TIMEOUT_MS = 5_000;

type ConfigurableRemoteAccessServer = Pick<
  Server,
  'timeout' | 'requestTimeout' | 'keepAliveTimeout'
>;

/**
 * Keep active requests unlimited for SSE while bounding idle HTTP keep-alive
 * sockets. A zero keepAliveTimeout leaves every completed Cloudflare origin
 * connection open forever and causes the local proxy pool to grow without
 * bound under ordinary polling.
 */
export function configureRemoteAccessServerTimeouts(server: ConfigurableRemoteAccessServer): void {
  server.timeout = 0;
  server.requestTimeout = 0;
  server.keepAliveTimeout = REMOTE_ACCESS_KEEP_ALIVE_TIMEOUT_MS;
}
