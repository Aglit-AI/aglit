import type { WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import frames, { type RelayBytes } from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';
import flow from '../../../../host-setup-shared/src/remote-relay/http-flow.cjs';

const { Kind, frame, headerFrame, readHeaders, validFrame, headerEntries, endToEndHeaders } = frames;
const { relaySender } = flow;
const HEADER_TIMEOUT_MS = 30_000;
const BODYLESS = new Set([204, 205, 304]);

export function forwardRelayHttpRequest(request: Request, socket: WorkerWebSocket): Promise<Response> {
  if (request.signal.aborted) {
    socket.close(1000, 'Request cancelled');
    return Promise.resolve(new Response(null, { status: 499 }));
  }

  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(resolveResponse => { resolve = resolveResponse; });
  let closed = false;
  let receivedHeaders = false;
  let endReceived = false;
  let expectingBody = false;
  let chunk: Uint8Array<ArrayBuffer> | undefined;
  let pull: (() => void) | undefined;
  let body: ReadableStreamDefaultController<Uint8Array>;
  let inputReader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  const send = (bytes: RelayBytes) => socket.send(bytes);
  const sender = relaySender(send);

  const abort = () => close(new Error('Relay request cancelled'), 499);
  const timeout = setTimeout(() => close(new Error('Desktop response timed out'), 504), HEADER_TIMEOUT_MS);

  function close(error?: Error, status = 502) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    request.signal.removeEventListener('abort', abort);
    const stop = error ?? new Error('Relay request completed');
    sender.abort(stop);
    void inputReader?.cancel(stop).catch(() => {});
    if (error) {
      if (expectingBody) {
        if (status === 499) body.close();
        else body.error(error);
      }
      if (!receivedHeaders) resolve(new Response(null, { status, headers: { 'Cache-Control': 'no-store' } }));
    }
    const pending = pull;
    pull = undefined;
    pending?.();
    try { socket.close(1000, 'Relay request completed'); } catch { /* Already disconnected. */ }
  }

  function flush() {
    if (!pull) return;
    const pending = pull;
    if (chunk) {
      pull = undefined;
      body.enqueue(chunk);
      chunk = undefined;
      send(frame(Kind.ack));
      pending();
    } else if (endReceived) {
      body.close();
      close();
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) { body = controller; },
    pull() {
      return new Promise<void>(resolvePull => {
        pull = resolvePull;
        try { flush(); } catch { close(new Error('Relay delivery failed')); }
      });
    },
    cancel() { close(new Error('Relay response cancelled')); },
  }, { highWaterMark: 0 });

  socket.addEventListener('message', event => {
    try {
      if (!(event.data instanceof ArrayBuffer)) throw new Error('Invalid relay frame');
      const bytes = new Uint8Array(event.data);
      if (!validFrame(bytes) || endReceived) throw new Error('Invalid relay frame');
      const kind = bytes[0];
      if (kind === Kind.ack) {
        sender.acknowledge();
      } else if (kind === Kind.cancel) {
        close(new Error('Desktop request interrupted'));
      } else if (kind === Kind.headers && !receivedHeaders) {
        const { status, headers } = readHeaders(bytes);
        if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599 || !Array.isArray(headers)) {
          throw new Error('Invalid desktop response');
        }
        expectingBody = request.method !== 'HEAD' && !BODYLESS.has(status);
        const response = new Response(expectingBody ? stream : null, {
          status, headers: endToEndHeaders(headers), encodeBody: 'manual',
        });
        receivedHeaders = true;
        clearTimeout(timeout);
        resolve(response);
      } else if (kind === Kind.end && receivedHeaders) {
        endReceived = true;
        if (expectingBody) flush();
        else close();
      } else if (kind === Kind.data && expectingBody && !chunk) {
        chunk = bytes.subarray(1);
        flush();
      } else {
        throw new Error('Unexpected relay response');
      }
    } catch {
      close(new Error('Invalid desktop response'));
    }
  });
  socket.addEventListener('close', () => {
    if (!endReceived) close(new Error('Desktop disconnected'));
  });
  socket.addEventListener('error', () => close(new Error('Relay connection failed')));
  request.signal.addEventListener('abort', abort, { once: true });

  async function sendRequest() {
    socket.binaryType = 'arraybuffer';
    socket.accept();
    const url = new URL(request.url);
    send(headerFrame({
      method: request.method,
      path: url.pathname + url.search,
      headers: endToEndHeaders(headerEntries(request.headers)),
    }));
    if (request.body) {
      inputReader = request.body.getReader();
      try {
        for (;;) {
          const { value, done } = await inputReader.read();
          if (done) break;
          await sender.write(value);
        }
      } finally {
        inputReader.releaseLock();
        inputReader = undefined;
      }
    }
    if (!closed) send(frame(Kind.end));
  }

  void sendRequest().catch(() => close(new Error('Relay request delivery failed')));
  return promise;
}
