import type { WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import frames, { type RelayBytes } from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';
import flow from '../../../../host-setup-shared/src/remote-relay/http-flow.cjs';

const {
  CHUNK_BYTES, Kind, frame, headerFrame, readHeaders, validFrame, headerEntries, endToEndHeaders, messageFrames, messageAssembler, closeFrame, readClose,
} = frames;
const { RELAY_WINDOW, relaySender } = flow;
// Longest silence allowed before the response starts. Each acknowledged upload chunk restarts it,
// so a large attachment on a slow link is cut off only when the computer stops taking data.
const HEADER_TIMEOUT_MS = 30_000;
// Uploads this large are recorded with their size and duration, so a slow link shows in the logs.
const LOGGED_UPLOAD_BYTES = 1024 * 1024;
const BODYLESS = new Set([204, 205, 304]);

/** `window` is how many upload frames the computer accepts before it acknowledges the first. */
export function forwardRelayHttpRequest(request: Request, socket: WorkerWebSocket, window = 1): Promise<Response> {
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
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let pull: (() => void) | undefined;
  let body: ReadableStreamDefaultController<Uint8Array>;
  let inputReader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  let uploadedBytes = 0;
  let uploadStartedAt = 0;
  let uploadFinished = false;
  // Metadata only: no path, identifiers, headers or content.
  const uploadDetails = () => ({ method: request.method, bytes: uploadedBytes,
    elapsedMs: Date.now() - uploadStartedAt, ...sender.timing() });

  const send = (bytes: RelayBytes) => socket.send(bytes);
  const sender = relaySender(send, window);

  const abort = () => close(new Error('Relay request cancelled'), 499);
  const startTimeout = () => setTimeout(() => close(new Error('Desktop response timed out'), 504), HEADER_TIMEOUT_MS);
  let timeout = startTimeout();
  const noteUploadProgress = () => {
    if (closed || receivedHeaders) return;
    clearTimeout(timeout);
    timeout = startTimeout();
  };

  function close(error?: Error, status = 502) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    request.signal.removeEventListener('abort', abort);
    const stop = error ?? new Error('Relay request completed');
    sender.abort(stop);
    void inputReader?.cancel(stop).catch(() => {});
    if (error && uploadStartedAt && !receivedHeaders && status !== 499)
      console.warn('[HostedRelay] Upload failed', { ...uploadDetails(), uploadFinished, status, reason: error.message });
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
    const chunk = chunks.shift();
    if (chunk) {
      pull = undefined;
      body.enqueue(chunk);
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
        noteUploadProgress();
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
      } else if (kind === Kind.data && expectingBody && chunks.length < RELAY_WINDOW) {
        chunks.push(bytes.subarray(1));
        flush();
      } else {
        throw new Error('Unexpected relay response');
      }
    } catch {
      close(new Error('Invalid desktop response'));
    }
  });
  socket.addEventListener('close', event => {
    if (!endReceived) close(new Error(event.reason || 'Desktop disconnected'));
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
      // Older computers ignore this and send the response one frame at a time.
      window: RELAY_WINDOW,
    }));
    if (request.body) {
      uploadStartedAt = Date.now();
      inputReader = request.body.getReader();
      try {
        // Workers hands a body over in 4 KB reads. Fill each frame, or every 4 KB costs a round trip.
        const pending = new Uint8Array(CHUNK_BYTES);
        let filled = 0;
        const flushPending = async () => {
          if (!filled) return;
          const bytes = filled;
          filled = 0;
          await sender.write(pending.slice(0, bytes));
          uploadedBytes += bytes;
        };
        for (;;) {
          const { value, done } = await inputReader.read();
          if (done) break;
          for (let offset = 0; offset < value.byteLength;) {
            const part = value.subarray(offset, offset + CHUNK_BYTES - filled);
            pending.set(part, filled);
            filled += part.byteLength;
            offset += part.byteLength;
            if (filled === CHUNK_BYTES) await flushPending();
          }
        }
        await flushPending();
        await sender.drain();
        uploadFinished = true;
        if (uploadedBytes >= LOGGED_UPLOAD_BYTES) console.log('[HostedRelay] Upload delivered', uploadDetails());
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

const UPGRADE_TIMEOUT_MS = 15_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Carry one upgraded WebSocket over its own relay request socket. */
export function forwardRelayWebSocket(request: Request, relay: WorkerWebSocket): Promise<Response> {
  relay.binaryType = 'arraybuffer';
  relay.accept();
  const url = new URL(request.url);
  return new Promise<Response>(resolve => {
    let settled = false;
    let client: WorkerWebSocket | undefined;
    const assemble = messageAssembler();
    const finish = (response: Response) => { if (!settled) { settled = true; clearTimeout(timer); resolve(response); } };
    const fail = (status: number) => {
      try { relay.close(1000, 'Relay WebSocket closed'); } catch { /* Already closed. */ }
      try { client?.close(1011, 'Device WebSocket closed'); } catch { /* Already closed. */ }
      finish(new Response(null, { status, headers: { 'Cache-Control': 'no-store' } }));
    };
    const timer = setTimeout(() => fail(504), UPGRADE_TIMEOUT_MS);
    relay.addEventListener('message', event => {
      try {
        if (!(event.data instanceof ArrayBuffer)) throw new Error('Invalid relay frame');
        const bytes = new Uint8Array(event.data);
        if (!validFrame(bytes)) throw new Error('Invalid relay frame');
        const kind = bytes[0];
        if (!client) {
          if (kind === Kind.cancel) return fail(502);
          if (kind !== Kind.headers) throw new Error('Unexpected relay frame');
          const { status, headers } = readHeaders(bytes);
          if (status !== 101) return fail(typeof status === 'number' && status >= 400 && status <= 599 ? status : 502);
          const pair = new WebSocketPair();
          client = pair[1] as unknown as WorkerWebSocket;
          client.accept();
          client.addEventListener('message', message => {
            try {
              const data = typeof message.data === 'string' ? textEncoder.encode(message.data) : new Uint8Array(message.data as ArrayBuffer);
              for (const part of messageFrames(data, typeof message.data !== 'string')) relay.send(part);
            } catch { fail(502); }
          });
          client.addEventListener('close', closed => {
            try { relay.send(closeFrame(closed.code, closed.reason)); } catch { /* Relay already closed. */ }
            try { relay.close(1000, 'Viewer WebSocket closed'); } catch { /* Already closed. */ }
          });
          client.addEventListener('error', () => { try { relay.send(frame(Kind.cancel)); relay.close(1000, 'Viewer WebSocket failed'); } catch { /* Already closed. */ } });
          const accepted = new Headers();
          const protocol = (Array.isArray(headers) ? headers : []).find(([name]) => name.toLowerCase() === 'sec-websocket-protocol');
          if (protocol) accepted.set('sec-websocket-protocol', protocol[1]);
          finish(new Response(null, { status: 101, webSocket: pair[0], headers: accepted } as ResponseInit));
          return;
        }
        if (kind === Kind.close) {
          const { code, reason } = readClose(bytes);
          try { client.close(code, reason); } catch { client.close(1000); }
          return;
        }
        if (kind === Kind.cancel) { client.close(1011, 'Device WebSocket closed'); return; }
        const message = assemble(bytes);
        if (message) client.send(message.binary ? message.data : textDecoder.decode(message.data));
      } catch {
        fail(502);
      }
    });
    relay.addEventListener('close', () => {
      if (!client) return fail(502);
      try { client.close(1011, 'Device relay disconnected'); } catch { /* Already closed. */ }
    });
    relay.addEventListener('error', () => fail(502));
    try {
      relay.send(headerFrame({
        method: 'GET', path: url.pathname + url.search, upgrade: 'websocket',
        headers: endToEndHeaders(headerEntries(request.headers)),
      }));
    } catch { fail(502); }
  });
}
