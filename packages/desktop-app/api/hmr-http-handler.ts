import type { RequestListener, Server } from 'node:http';

/** Keep the listening socket stable while replacing the complete application graph. */
export function installHotSwappableHttpHandler(server: Server): (next: RequestListener) => void {
  const listeners = server.listeners('request');
  if (listeners.length !== 1) {
    throw new Error('Expected the owned HTTP application listener before installing HMR');
  }
  let current = listeners[0] as RequestListener;
  const dispatch: RequestListener = (request, response) => current.call(server, request, response);
  server.removeListener('request', current);
  server.on('request', dispatch);
  return next => {
    current = next;
  };
}
