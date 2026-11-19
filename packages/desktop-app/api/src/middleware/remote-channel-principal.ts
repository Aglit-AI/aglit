import type { Request, Response } from 'express';
import { createEncryptedSseEncoder } from '../routers/remote-sse-encryption';

export type RemoteChannelResponder = {
  kind: 'viewer' | 'managed-device';
  requestNonce: string;
  sealResponse(payload: unknown, status: number): unknown;
  stream?(status: number): { seal(payload: unknown): unknown; close(): unknown };
};
const channels = new WeakMap<Request, RemoteChannelResponder>();
const prepared = new WeakMap<Request, RemoteChannelResponder>();
export const getAuthenticatedRemoteChannel = (req: Request): RemoteChannelResponder | undefined =>
  channels.get(req);
export const admitPreparedRemoteChannel = (req: Request): void => {
  const channel = prepared.get(req);
  if (!channel) throw new Error('Authenticated remote response channel required');
  channels.set(req, channel);
};
const MAX_BUFFERED_RESPONSE_BYTES = 64 * 1024 * 1024;
const isClosed = (res: Response) => res.destroyed || res.writableEnded;

/** Only an endpoint authentication adapter can prepare and admit this request-object channel.
 * This is the sole writer of protected JSON, finite binary responses and SSE ciphertext.
 */
export function prepareRemoteChannelResponse(
  req: Request,
  res: Response,
  channel: RemoteChannelResponder
): void {
  if (prepared.has(req)) throw new Error('Remote response channel already installed');
  if (res.headersSent) throw new Error('Remote response headers already sent');
  prepared.set(req, channel);
  const json = res.json.bind(res),
    send = res.send.bind(res),
    write = res.write.bind(res),
    end = res.end.bind(res);
  const flush = res.flushHeaders?.bind(res);
  const writeHead = res.writeHead?.bind(res);
  let internal = false;
  let complete = false;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let stream: ReturnType<NonNullable<RemoteChannelResponder['stream']>> | undefined;
  let encoder: ReturnType<typeof createEncryptedSseEncoder> | undefined;
  const withInternal = <T>(action: () => T): T => {
    internal = true;
    try {
      return action();
    } finally {
      internal = false;
    }
  };
  const headers = (sse: boolean): void => {
    if (res.headersSent) return;
    for (const name of [
      'Content-Length',
      'Content-Disposition',
      'Content-Range',
      'ETag',
      'Last-Modified',
      'Location',
    ])
      res.removeHeader(name);
    res.setHeader('Content-Type', sse ? 'text/event-stream' : 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Aglit-Encrypted', '1');
  };
  const asBinary = (bytes: Buffer): unknown => ({
    _binary: true,
    encoding: 'base64',
    data: bytes.toString('base64'),
    contentType: String(res.getHeader('Content-Type') ?? 'application/octet-stream'),
    filename: /filename="?([^";]+)"?/.exec(String(res.getHeader('Content-Disposition') ?? ''))?.[1],
    cacheControl: 'no-store',
  });
  const sendPayload = (payload: unknown): Response => {
    if (complete || isClosed(res)) return res;
    try {
      if (res.statusCode === 204 || res.statusCode === 205) res.statusCode = 200;
      const traceId = res.locals?.chatDetailTraceId;
      const startedAt = traceId ? Date.now() : 0;
      const chatTiming = traceId && res.statusCode === 200 ? res.locals.compactChatTiming : undefined;
      const sealStartedAt = chatTiming ? performance.now() : 0;
      const sealed = channel.sealResponse(payload, res.statusCode);
      if (chatTiming) {
        const sealFinishedAt = performance.now();
        res.append('Server-Timing', [
          `device_signed_admission;dur=${Math.round(chatTiming.admittedAt - chatTiming.startedAt)}`,
          `device_chat_read;dur=${Math.round(sealStartedAt - chatTiming.admittedAt)}`,
          `device_seal;dur=${Math.round(sealFinishedAt - sealStartedAt)}`,
        ].join(', '));
      }
      if (traceId && Date.now() - startedAt >= 250)
        console.log(`[ChatDetailLatency] trace=${traceId} event=encrypted encryptMs=${Date.now() - startedAt}`);
      headers(false);
      complete = true;
      return withInternal(() => json(sealed));
    } catch {
      res.destroy();
      return res;
    }
  };
  const isSse = () => String(res.getHeader('Content-Type') ?? '').includes('text/event-stream');
  const requireStream = () => {
    if (!stream) {
      if (!channel.stream) throw new Error('Streaming is unavailable on this remote channel');
      stream = channel.stream(res.statusCode);
      encoder = createEncryptedSseEncoder((payload) => stream!.seal(payload));
      headers(true);
    }
    return encoder!;
  };
  const buffer = (chunk: unknown, encoding?: BufferEncoding) => {
    const bytes =
      typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.from(chunk as Uint8Array);
    pendingBytes += bytes.length;
    if (pendingBytes > MAX_BUFFERED_RESPONSE_BYTES)
      throw new Error('Remote binary response exceeds limit; use a scoped asset read');
    pending.push(bytes);
  };
  res.json = ((payload: unknown) =>
    internal ? json(payload) : sendPayload(payload)) as typeof res.json;
  res.send = ((payload: unknown) => {
    if (internal) return send(payload);
    if (
      payload != null &&
      typeof payload === 'object' &&
      !Buffer.isBuffer(payload) &&
      !(payload instanceof Uint8Array)
    )
      return sendPayload(payload);
    if (
      typeof payload === 'string' &&
      String(res.getHeader('Content-Type') ?? '').includes('application/json')
    ) {
      try {
        return sendPayload(JSON.parse(payload));
      } catch {
        res.destroy();
        return res;
      }
    }
    return sendPayload(
      payload == null
        ? null
        : asBinary(
            Buffer.isBuffer(payload) || payload instanceof Uint8Array
              ? Buffer.from(payload)
              : Buffer.from(String(payload))
          )
    );
  }) as typeof res.send;
  res.write = ((chunk: unknown, ...args: unknown[]) => {
    if (internal) return (write as any)(chunk, ...args);
    if (complete || isClosed(res)) return false;
    try {
      let ready = true;
      if (isSse())
        for (const frame of requireStream().push(chunk as string | Uint8Array))
          ready = withInternal(() => write(frame)) && ready;
      else buffer(chunk, typeof args[0] === 'string' ? (args[0] as BufferEncoding) : undefined);
      const callback = args.find((arg) => typeof arg === 'function');
      if (callback) queueMicrotask(callback as () => void);
      return ready;
    } catch (error) {
      console.warn('[RemoteChannel] Response encryption failed', error instanceof Error ? error.name : 'UnknownError');
      res.destroy();
      return false;
    }
  }) as typeof res.write;
  res.end = ((chunk?: unknown, ...args: unknown[]) => {
    if (internal) return (end as any)(chunk, ...args);
    if (complete || isClosed(res)) return res;
    try {
      if (isSse()) {
        const current = requireStream();
        if (chunk != null && typeof chunk !== 'function')
          for (const frame of current.push(chunk as string | Uint8Array))
            withInternal(() => write(frame));
        for (const frame of current.finish()) withInternal(() => write(frame));
        withInternal(() => write(`data: ${JSON.stringify(stream!.close())}\n\n`));
        complete = true;
        const callback = [chunk, ...args].find((arg) => typeof arg === 'function');
        return withInternal(() => (callback ? end(callback as () => void) : end()));
      }
      if (chunk != null && typeof chunk !== 'function')
        buffer(chunk, typeof args[0] === 'string' ? (args[0] as BufferEncoding) : undefined);
      const bytes = Buffer.concat(pending, pendingBytes);
      const payload = !pendingBytes
        ? null
        : String(res.getHeader('Content-Type') ?? '').includes('application/json')
          ? JSON.parse(bytes.toString('utf8'))
          : asBinary(bytes);
      pending = [];
      const result = sendPayload(payload);
      const callback = [chunk, ...args].find((arg) => typeof arg === 'function');
      if (callback) queueMicrotask(callback as () => void);
      return result;
    } catch {
      res.destroy();
      return res;
    }
  }) as typeof res.end;
  res.writeHead = ((status: number, ...args: any[]) => {
    if (internal) return (writeHead as any)(status, ...args);
    res.statusCode = status;
    const supplied = typeof args[0] === 'string' ? args[1] : args[0];
    if (Array.isArray(supplied)) {
      for (let i = 0; i < supplied.length; i += 2) res.setHeader(supplied[i], supplied[i + 1]);
    } else if (supplied) {
      for (const [name, value] of Object.entries(supplied)) res.setHeader(name, value as string);
    }
    return res;
  }) as typeof res.writeHead;
  res.flushHeaders = () => {
    if (internal) {
      flush?.();
      return;
    }
    if (isSse()) {
      try {
        requireStream();
        withInternal(() => flush?.());
      } catch {
        res.destroy();
      }
    }
  };
}
