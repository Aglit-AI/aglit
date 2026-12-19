import { Agent, buildConnector } from 'undici';

// A lost handshake otherwise holds up the first token for ten seconds. Only
// retry while Undici is acquiring a socket. No HTTP bytes can have been sent
// through this socket yet, and the request and stream keep their normal limits.
const connect = buildConnector({ timeout: 2_500 });
const dispatcher = new Agent({
  connect(options, ready) {
    connect(options, (error, socket) => {
      if (!error) return ready(null, socket);
      if ((error as NodeJS.ErrnoException).code !== 'UND_ERR_CONNECT_TIMEOUT') {
        return ready(error, null);
      }
      console.warn('[ModelProxy] Codex connection timed out before send, reconnecting once');
      connect(options, ready);
    });
  },
});

// Node types refer to a separate undici-types version with different FormData
// iterators. This route sends a serialized string via the Node dispatcher API.
export const codexResponsesDispatcher = dispatcher as unknown as RequestInit['dispatcher'];
