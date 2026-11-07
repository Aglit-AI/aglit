import type { RequestListener, Server } from 'node:http';
import { createHandlerGeneration } from '@aglit-ai/runtime-api/node/server/handler-generation';

/** Keep HTTP/SSE/WebSocket listeners stable. Existing responses retain the
 * implementation selected at arrival; activation never waits for them. */
export function installHotSwappableHttpHandler(server: Server): (next: RequestListener) => void {
  const listeners = server.listeners('request');
  if (listeners.length !== 1) {
    throw new Error('Expected the owned HTTP application listener before installing HMR');
  }
  const initial = listeners[0] as RequestListener;
  const generations = createHandlerGeneration(initial);
  const dispatch: RequestListener = (request, response) => {
    const lease = generations.acquire();
    const release = () => {
      response.removeListener('finish', release);
      response.removeListener('close', release);
      lease.release();
    };
    response.once('finish', release);
    response.once('close', release);
    try { return lease.value.call(server, request, response); }
    catch (error) { release(); throw error; }
  };
  server.removeListener('request', initial);
  server.on('request', dispatch);
  return next => generations.activate(next);
}
