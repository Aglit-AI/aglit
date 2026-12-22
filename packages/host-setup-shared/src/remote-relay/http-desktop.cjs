const http = require('node:http');
const WebSocket = require('ws');
const {
  Kind, MAX_FRAME_BYTES, MAX_MESSAGE_BYTES, ROUTE_BYTES, frame, headerFrame, readHeaders, routeFrame, readRoute,
  validFrame, endToEndHeaders, messageFrames, messageAssembler, closeFrame, readClose,
} = require('./http-frames.cjs');
const { RELAY_WINDOW, relayWindow, relaySender } = require('./http-flow.cjs');
// Uploads this large are recorded, with how long this computer took to accept each piece.
const LOGGED_UPLOAD_BYTES = 1024 * 1024;

function attachHttpRelay(socket, port) {
  const requests = new Map();
  // Upgraded WebSockets share the relay's per-device stream limit.
  const sockets = new Map();

  function dispose(id, error) {
    const upgraded = sockets.get(id);
    if (upgraded) {
      sockets.delete(id);
      try { upgraded.socket.terminate(); } catch { /* Already closed. */ }
      return;
    }
    const entry = requests.get(id);
    if (!entry) return;
    requests.delete(id);
    if (!entry.endedInput) logUpload(entry, error);
    entry.responseSender.abort(error);
    entry.request.destroy();
    entry.response?.destroy();
  }

  // Sizes and timings only: no path, headers or content.
  function logUpload(entry, error) {
    const { bytes, pieces, writeMs, maxWriteMs, startedAt } = entry.upload;
    if (bytes < LOGGED_UPLOAD_BYTES) return;
    const details = JSON.stringify({ bytes, pieces, elapsedMs: Date.now() - startedAt,
      averageWriteMs: Math.round(writeMs / pieces), maxWriteMs, ...(error ? { reason: error.message } : {}) });
    if (error) console.warn('[DeviceRelay] Upload interrupted ' + details);
    else console.log('[DeviceRelay] Upload received ' + details);
  }

  function startWebSocket(id, path, headers) {
    const forwarded = endToEndHeaders(headers);
    const protocols = forwarded
      .filter(([name]) => name.toLowerCase() === 'sec-websocket-protocol')
      .flatMap(([, value]) => value.split(',').map(token => token.trim()).filter(Boolean));
    const local = new WebSocket('ws://127.0.0.1:' + port + path, protocols, {
      headers: Object.fromEntries(forwarded.filter(([name]) => name.toLowerCase() !== 'sec-websocket-protocol')),
      followRedirects: false, perMessageDeflate: false, maxPayload: MAX_MESSAGE_BYTES, handshakeTimeout: 15000,
    });
    const entry = { socket: local, open: false, assemble: messageAssembler() };
    sockets.set(id, entry);
    local.on('open', () => {
      if (sockets.get(id) !== entry) return local.terminate();
      entry.open = true;
      const accepted = local.protocol ? [['sec-websocket-protocol', local.protocol]] : [];
      try { send(id, headerFrame({ status: 101, headers: accepted })); } catch (error) { dispose(id, error); }
    });
    local.on('unexpected-response', (_request, response) => {
      response.resume();
      if (sockets.get(id) !== entry) return;
      sockets.delete(id);
      try {
        send(id, headerFrame({ status: response.statusCode >= 200 && response.statusCode <= 599 ? response.statusCode : 502, headers: [] }));
        send(id, frame(Kind.end));
      } catch { /* Relay already closed. */ }
      local.terminate();
    });
    local.on('message', (data, binary) => {
      if (sockets.get(id) !== entry) return;
      const bytes = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
      try { for (const part of messageFrames(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), binary)) send(id, part); }
      catch (error) { dispose(id, error); }
    });
    local.on('close', (code, reason) => {
      if (sockets.get(id) !== entry) return;
      sockets.delete(id);
      try { send(id, entry.open ? closeFrame(code, reason.toString()) : frame(Kind.cancel)); } catch { /* Relay already closed. */ }
    });
    local.on('error', () => { /* close follows */ });
  }

  function receiveWebSocket(id, entry, payload) {
    const kind = payload[0];
    if (kind === Kind.cancel) return dispose(id, new Error('Relay WebSocket cancelled'));
    if (!entry.open) throw new Error('WebSocket frame before open');
    if (kind === Kind.close) {
      const { code, reason } = readClose(payload);
      sockets.delete(id);
      try { entry.socket.close(code, reason); } catch { entry.socket.terminate(); }
      return;
    }
    if (kind !== Kind.text && kind !== Kind.binary && kind !== Kind.more) throw new Error('Unexpected WebSocket frame');
    const message = entry.assemble(payload);
    if (message) entry.socket.send(Buffer.from(message.data), { binary: message.binary });
  }

  function send(id, bytes) {
    if (socket.readyState !== 1) throw new Error('Relay socket closed');
    socket.send(routeFrame(id, bytes));
  }

  function start(id, bytes) {
    const { method, path, headers, upgrade, window } = readHeaders(bytes);
    if (upgrade !== undefined) {
      if (upgrade !== 'websocket' || method !== 'GET' || requests.size + sockets.size >= 64 ||
          typeof path !== 'string' || !/^\/(?!\/)/.test(path) || /[\\\r\n#]/.test(path) || !Array.isArray(headers))
        throw new Error('Invalid relay WebSocket request');
      return startWebSocket(id, path, headers);
    }
    if (requests.size + sockets.size >= 64 || typeof method !== 'string' ||
        !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method) ||
        typeof path !== 'string' || !/^\/(?!\/)/.test(path) || /[\\\r\n#]/.test(path) ||
        !Array.isArray(headers)) throw new Error('Invalid relay request');
    const outgoing = http.request({
      host: '127.0.0.1',
      port,
      path,
      method,
      // Keep-alive lets the local server read out an upload it refuses. With `close` it resets the
      // connection under the frames still arriving, and its answer (401, 413) is lost.
      headers: ['Host', '127.0.0.1:' + port, 'Connection', 'keep-alive', ...endToEndHeaders(headers).flat()],
      agent: false,
    });
    const entry = {
      request: outgoing,
      pendingInput: 0,
      upload: { bytes: 0, pieces: 0, writeMs: 0, maxWriteMs: 0, startedAt: Date.now() },
      endedInput: false,
      endedOutput: false,
      response: undefined,
      responseSender: relaySender(payload => send(id, payload), relayWindow(window)),
    };
    requests.set(id, entry);
    function cancel() {
      if (requests.has(id)) {
        try { send(id, frame(Kind.cancel)); } catch { /* Transport already closed. */ }
      }
      dispose(id, new Error('Local request interrupted'));
    }
    outgoing.on('error', cancel);
    outgoing.on('response', async response => {
      entry.response = response;
      try {
        const headers = [];
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          headers.push([response.rawHeaders[i], response.rawHeaders[i + 1]]);
        }
        send(id, headerFrame({ status: response.statusCode, headers: endToEndHeaders(headers) }));
        for await (const chunk of response) await entry.responseSender.write(chunk);
        await entry.responseSender.drain();
        entry.endedOutput = true;
        send(id, frame(Kind.end));
        if (entry.endedInput) requests.delete(id);
      } catch {
        cancel();
      }
    });
    outgoing.flushHeaders();
  }

  function receive(bytes) {
    if (bytes.byteLength > MAX_FRAME_BYTES + ROUTE_BYTES) throw new Error('Oversized relay frame');
    const [id, payload] = readRoute(bytes);
    if (!/^[a-f0-9-]{36}$/.test(id) || !validFrame(payload)) throw new Error('Invalid relay frame');
    const upgraded = sockets.get(id);
    if (upgraded) return receiveWebSocket(id, upgraded, payload);
    const entry = requests.get(id);
    const kind = payload[0];
    if (kind === Kind.headers) {
      if (entry) throw new Error('Duplicate relay request');
      start(id, payload);
    } else if (entry) {
      if (kind === Kind.cancel) {
        dispose(id, new Error('Relay request cancelled'));
      } else if (kind === Kind.ack) {
        entry.responseSender.acknowledge();
      } else if (entry.endedInput || entry.pendingInput >= (kind === Kind.end ? 1 : RELAY_WINDOW)) {
        throw new Error('Unexpected request body frame');
      } else if (kind === Kind.end) {
        entry.endedInput = true;
        logUpload(entry);
        entry.request.end();
        if (entry.endedOutput) requests.delete(id);
      } else {
        const receivedAt = Date.now();
        entry.pendingInput += 1;
        entry.request.write(payload.subarray(1), error => {
          if (error || requests.get(id) !== entry) return;
          entry.pendingInput -= 1;
          const elapsed = Date.now() - receivedAt, upload = entry.upload;
          upload.bytes += payload.byteLength - 1; upload.pieces += 1;
          upload.writeMs += elapsed; upload.maxWriteMs = Math.max(upload.maxWriteMs, elapsed);
          try { send(id, frame(Kind.ack)); } catch (failure) { dispose(id, failure); }
        });
      }
    }
  }

  socket.on('message', (message, binary) => {
    try {
      if (!binary || !ArrayBuffer.isView(message)) throw new Error('Invalid relay frame');
      receive(message);
    } catch (error) {
      console.warn('[DeviceRelay] Closing on an invalid frame ' + JSON.stringify({ reason: error.message }));
      socket.close(1008, 'Invalid relay frame');
    }
  });
  socket.on('close', () => {
    for (const id of [...requests.keys(), ...sockets.keys()]) dispose(id, new Error('Relay disconnected'));
  });
  return {
    close() { socket.close(1001, 'Relay stopped'); },
    get active() { return requests.size + sockets.size; },
  };
}

module.exports = { attachHttpRelay };
