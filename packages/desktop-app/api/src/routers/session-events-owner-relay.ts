import * as http from 'http';
import { pipeline } from 'stream';
import type { Request, Response } from 'express';
import { StringDecoder } from 'string_decoder';

const OWNER_EVENT_RELAY_VIA = 'aglit-session-events';

export function isHttpSessionEventRequest(req: Request): boolean {
  return typeof req.originalUrl === 'string' && Boolean(req.socket && req.headers);
}

// Via only suppresses another fan-out hop. It never grants auth, scope, or a target.
export function isOwnerSessionEventRelay(req: Request): boolean {
  return String(req.headers?.via ?? '').split(',').some(hop =>
    hop.trim().split(/\s+/)[1] === OWNER_EVENT_RELAY_VIA
  );
}

/** Called only inside the existing authenticated/scoped events handler. Forward the
 * original credentials and encrypted SSE bytes so the owner applies its middleware too.
 * This is a read subscription, never an alternate target for tools or provider work.
 */
export function relaySessionEventsToOwner(req: Request, res: Response, port: number): void {
  const upstream = http.request({
    hostname: '127.0.0.1',
    port,
    method: 'GET',
    path: req.originalUrl,
    headers: { ...req.headers, host: `127.0.0.1:${port}` },
    agent: false,
  });
  let receivedHeaders = false;
  const headerTimeout = setTimeout(() => {
    if (!receivedHeaders) upstream.destroy(new Error('Session event owner did not respond'));
  }, 15_000);
  headerTimeout.unref();
  const cleanup = () => {
    clearTimeout(headerTimeout);
    upstream.destroy();
  };
  res.once('close', cleanup);
  upstream.once('response', ownerResponse => {
    receivedHeaders = true;
    clearTimeout(headerTimeout);
    if (res.destroyed || res.writableEnded) {
      ownerResponse.destroy();
      return;
    }
    // BaseRouter has already flushed the authorized SSE/encryption headers.
    // Never forward an auth/error body as a successful event stream.
    const encrypted = res.getHeader('X-Aglit-Encrypted') === '1';
    const serverKey = res.getHeader('x-aglit-server-encryption-key');
    if (
      ownerResponse.statusCode !== 200 ||
      (ownerResponse.headers['x-aglit-encrypted'] === '1') !== encrypted ||
      (encrypted && ownerResponse.headers['x-aglit-server-encryption-key'] !== serverKey)
    ) {
      ownerResponse.destroy();
      res.destroy();
      return;
    }
    if (!res.headersSent) res.writeHead(200, ownerResponse.headers);
    pipeline(ownerResponse, res, () => {
      res.removeListener('close', cleanup);
      cleanup();
    });
  });
  upstream.once('error', () => {
    clearTimeout(headerTimeout);
    res.removeListener('close', cleanup);
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) res.destroy();
    else res.status(502).json({ error: 'session_event_owner_unavailable' });
  });
  upstream.end();
}

/** Read one existing global stream without forwarding its snapshots or SSE framing.
 * Scope checks and decrypt/re-encrypt use the authenticated handler's existing context.
 * Any transport/parser failure closes the client so its normal reconnect path recovers.
 */
export function subscribeToOwnerSessionEvents(
  req: Request,
  res: Response,
  port: number,
  onPayload: (payload: unknown) => void
): () => void {
  let closed = false;
  let ownerResponse: http.IncomingMessage | undefined;
  const upstream = http.request({
    hostname: '127.0.0.1',
    port,
    method: 'GET',
    path: req.originalUrl,
    headers: {
      ...req.headers,
      host: `127.0.0.1:${port}`,
      via: [req.headers.via, `1.1 ${OWNER_EVENT_RELAY_VIA}`].filter(Boolean).join(', '),
    },
    agent: false,
  });
  const timer = setTimeout(() => fail(), 15_000);
  timer.unref();
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    ownerResponse?.destroy();
    upstream.destroy();
  };
  const fail = () => {
    if (closed) return;
    cleanup();
    res.destroy();
  };
  upstream.once('response', response => {
    ownerResponse = response;
    clearTimeout(timer);
    if (closed) {
      response.destroy();
      return;
    }
    const encrypted = res.getHeader('X-Aglit-Encrypted') === '1';
    if (
      response.statusCode !== 200 ||
      (response.headers['x-aglit-encrypted'] === '1') !== encrypted ||
      (encrypted &&
        response.headers['x-aglit-server-encryption-key'] !==
          res.getHeader('x-aglit-server-encryption-key'))
    ) {
      fail();
      return;
    }
    const decoder = new StringDecoder('utf8');
    let pending = '';
    response.on('data', (chunk: Buffer) => {
      if (closed) return;
      pending += decoder.write(chunk);
      if (Buffer.byteLength(pending) > 1024 * 1024) {
        fail();
        return;
      }
      for (;;) {
        const delimiter = /\r?\n\r?\n/.exec(pending);
        if (!delimiter) break;
        const frame = pending.slice(0, delimiter.index);
        pending = pending.slice(delimiter.index + delimiter[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        try {
          onPayload(JSON.parse(data));
        } catch {
          fail();
          return;
        }
      }
    });
    response.once('error', fail);
    response.once('end', fail);
    response.once('aborted', fail);
  });
  upstream.once('error', fail);
  upstream.end();
  return cleanup;
}
