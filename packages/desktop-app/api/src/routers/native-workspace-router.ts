import type { Request, Response } from 'express';
import { once } from 'node:events';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { requestNativeWorkspace } from '../services/devices/native-workspace-request';
import { getLocalSdkAuthorizationHeaders, isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';

/** Transport only; product operations are implemented at their canonical peer route. */
export function nativeWorkspaceHandler(storage: FileStorageManager, streaming: boolean) {
  return async (req: Request, res: Response) => {
    if (!isAuthenticatedLocalSdkRequest(req)) { res.status(401).json({ error: 'original_native_sdk_required' }); return; }
    const abort = new AbortController();
    const close = () => abort.abort();
    res.once('close', close);
    try {
      const operation = req.body?.operation;
      if (!operation || operation.stream !== streaming) {
        res.status(400).json({ error: 'explicit_native_stream_mode_required' }); return;
      }
      // Bound foreground employee selection independently of long-lived streams.
      const signal = operation.operationId === 'getAgent'
        ? AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)])
        : abort.signal;
      const response = await requestNativeWorkspace(storage, req.body, async request => {
        const port = req.socket.localPort;
        const address = req.socket.localAddress;
        if (!port || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? ''))
          throw Error('Original local runtime listener required');
        const origin = `http://${address === '::1' ? '[::1]' : '127.0.0.1'}:${port}`;
        const url = new URL(request.path, origin);
        if (url.origin !== origin) throw Error('Canonical local runtime route required');
        url.search = request.query.toString();
        return fetch(url, {
          method: request.method,
          headers: {
            ...getLocalSdkAuthorizationHeaders(),
            'content-type': 'application/json',
            accept: streaming ? 'text/event-stream' : 'application/json',
          },
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
          redirect: 'error',
          signal,
        });
      }, signal);
      const headers: Record<string, string> = {};
      for (const key of ['content-type', 'cache-control']) {
        const value = response.headers.get(key); if (value) headers[key] = value;
      }
      if (streaming) {
        if (!response.ok || !response.headers.get('content-type')) {
          await response.body?.cancel();
          res.status(response.ok ? 502 : response.status).json({ error: 'native_peer_stream_unavailable' }); return;
        }
        res.status(response.status).set(headers);
        res.flushHeaders();
        const reader = response.body?.getReader();
        if (!reader) throw Error('Missing native peer stream');
        try {
          for (;;) {
            const next = await reader.read(); if (next.done) break;
            if (!res.write(Buffer.from(next.value))) await once(res, 'drain', { signal: abort.signal });
          }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
        res.end();
      } else {
        const reader = response.body?.getReader(); const chunks: Buffer[] = []; let size = 0;
        if (reader) try {
          for (;;) {
            const next = await reader.read(); if (next.done) break;
            size += next.value.byteLength;
            if (size > 8 * 1024 * 1024) throw Error('Native peer response too large');
            chunks.push(Buffer.from(next.value));
          }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
        res.json({ status: response.status, headers, bodyBase64: Buffer.concat(chunks).toString('base64') });
      }
    } catch (error) {
      // Closed diagnostics only: never peer response bodies, tokens or codes.
      const message = error instanceof Error ? error.message : '';
      const reason = (error as {code?: unknown})?.code === 'ACCOUNT_DEVICES_TIMEOUT' ? 'inventory_timeout'
        : error instanceof Error && error.name === 'TimeoutError' ? 'peer_timeout'
        : (error as {code?: unknown})?.code === 'MODEL_AUTHENTICATION_REQUIRED' ? 'device_verification_required'
        : message === 'Original native account changed' ? 'owner_changed'
        : message.startsWith('Private device authentication denied') ? 'peer_authentication_denied'
        : message.startsWith('Private device request unauthorized') ? 'peer_unauthorized' : 'peer_request_failed';
      console.warn('[NativeWorkspace] Request failed', { reason });
      if (!res.headersSent) res.status(503).json({ error: 'native_peer_unavailable', reason }); else res.destroy();
    } finally { res.removeListener('close', close); abort.abort(); }
  };
}
