const http = require('node:http');
const { Kind, MAX_FRAME_BYTES, ROUTE_BYTES, frame, headerFrame, readHeaders, routeFrame, readRoute, validFrame, endToEndHeaders } = require('./http-frames.cjs');
const { relaySender } = require('./http-flow.cjs');

function attachHttpRelay(socket, port) {
  const requests = new Map();

  function dispose(id, error) {
    const entry = requests.get(id);
    if (!entry) return;
    requests.delete(id);
    entry.responseSender.abort(error);
    entry.request.destroy();
    entry.response?.destroy();
  }

  function send(id, bytes) {
    if (socket.readyState !== 1) throw new Error('Relay socket closed');
    socket.send(routeFrame(id, bytes));
  }

  function start(id, bytes) {
    const { method, path, headers } = readHeaders(bytes);
    if (requests.size >= 32 || typeof method !== 'string' ||
        !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method) ||
        typeof path !== 'string' || !/^\/(?!\/)/.test(path) || /[\\\r\n#]/.test(path) ||
        !Array.isArray(headers)) throw new Error('Invalid relay request');
    const outgoing = http.request({
      host: '127.0.0.1',
      port,
      path,
      method,
      headers: ['Host', '127.0.0.1:' + port, ...endToEndHeaders(headers).flat()],
      agent: false,
    });
    const entry = {
      request: outgoing,
      pendingInput: false,
      endedInput: false,
      endedOutput: false,
      response: undefined,
      responseSender: relaySender(payload => send(id, payload)),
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
      } else if (entry.endedInput || entry.pendingInput) {
        throw new Error('Unexpected request body frame');
      } else if (kind === Kind.end) {
        entry.endedInput = true;
        entry.request.end();
        if (entry.endedOutput) requests.delete(id);
      } else {
        entry.pendingInput = true;
        entry.request.write(payload.subarray(1), error => {
          if (error || requests.get(id) !== entry) return;
          entry.pendingInput = false;
          try { send(id, frame(Kind.ack)); } catch (failure) { dispose(id, failure); }
        });
      }
    }
  }

  socket.on('message', (message, binary) => {
    try {
      if (!binary || !ArrayBuffer.isView(message)) throw new Error('Invalid relay frame');
      receive(message);
    } catch {
      socket.close(1008, 'Invalid relay frame');
    }
  });
  socket.on('close', () => {
    for (const id of requests.keys()) dispose(id, new Error('Relay disconnected'));
  });
  return { close() { socket.close(1001, 'Relay stopped'); } };
}

module.exports = { attachHttpRelay };
