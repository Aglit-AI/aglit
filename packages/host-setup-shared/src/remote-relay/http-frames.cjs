const CHUNK_BYTES = 65_536;
const ROUTE_BYTES = 36;
const MAX_FRAME_BYTES = 1 + CHUNK_BYTES;
const PROTOCOL = 'aglit-http-relay-v1';
// 1-5 carry HTTP. 6-9 carry an upgraded WebSocket: a message is zero or more
// `more` fragments followed by one `text` or `binary` frame; `close` holds an
// optional big-endian close code and UTF-8 reason.
const Kind = Object.freeze({ headers: 1, data: 2, ack: 3, end: 4, cancel: 5, text: 6, binary: 7, more: 8, close: 9 });
const MESSAGE_KINDS = new Set([6, 7, 8]);
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function frame(kind, payload = new Uint8Array()) {
  if (payload.byteLength > CHUNK_BYTES) throw new Error('Relay frame exceeds limit');
  const output = new Uint8Array(1 + payload.byteLength);
  output[0] = kind;
  output.set(payload, 1);
  return output;
}

function headerFrame(headers) {
  return frame(Kind.headers, encoder.encode(JSON.stringify(headers)));
}

function readHeaders(frameBytes) {
  return JSON.parse(decoder.decode(frameBytes.subarray(1)));
}

function routeFrame(id, frameBytes) {
  if (id.length !== ROUTE_BYTES || !/^[a-f0-9-]+$/.test(id)) throw new Error('Invalid relay route');
  const output = new Uint8Array(ROUTE_BYTES + frameBytes.byteLength);
  output.set(encoder.encode(id));
  output.set(frameBytes, ROUTE_BYTES);
  return output;
}

function readRoute(bytes) {
  return [decoder.decode(bytes.subarray(0, ROUTE_BYTES)), bytes.subarray(ROUTE_BYTES)];
}

function validFrame(bytes) {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_FRAME_BYTES) return false;
  const kind = bytes[0];
  if (kind === Kind.headers || kind === Kind.data) return bytes.byteLength > 1;
  if (MESSAGE_KINDS.has(kind)) return true;
  if (kind === Kind.close) return bytes.byteLength === 1 || bytes.byteLength >= 3 && bytes.byteLength <= 126;
  return bytes.byteLength === 1 && [Kind.ack, Kind.end, Kind.cancel].includes(kind);
}

/** Split one WebSocket message into relay frames. */
function messageFrames(payload, binary) {
  const frames = [];
  let offset = 0;
  while (payload.byteLength - offset > CHUNK_BYTES) {
    frames.push(frame(Kind.more, payload.subarray(offset, offset + CHUNK_BYTES)));
    offset += CHUNK_BYTES;
  }
  frames.push(frame(binary ? Kind.binary : Kind.text, payload.subarray(offset)));
  return frames;
}

/** Reassemble relay message frames; returns a message when one is complete. */
function messageAssembler() {
  let parts = [];
  let size = 0;
  return bytes => {
    const kind = bytes[0];
    const part = bytes.subarray(1);
    size += part.byteLength;
    if (size > MAX_MESSAGE_BYTES) throw new Error('Relay WebSocket message exceeds limit');
    parts.push(part);
    if (kind === Kind.more) return null;
    const data = new Uint8Array(size);
    let at = 0;
    for (const piece of parts) { data.set(piece, at); at += piece.byteLength; }
    parts = [];
    size = 0;
    return { binary: kind === Kind.binary, data };
  };
}

function closeFrame(code, reason) {
  if (!Number.isInteger(code) || code < 1000 || code > 4999 || code === 1005 || code === 1006 || code === 1015) {
    return frame(Kind.close);
  }
  let text = encoder.encode(String(reason ?? ''));
  if (text.byteLength > 123) text = text.subarray(0, 123);
  const payload = new Uint8Array(2 + text.byteLength);
  payload[0] = code >> 8;
  payload[1] = code & 0xff;
  payload.set(text, 2);
  return frame(Kind.close, payload);
}

function readClose(bytes) {
  if (bytes.byteLength < 3) return { code: 1000, reason: '' };
  let reason = '';
  try { reason = decoder.decode(bytes.subarray(3)); } catch { reason = ''; }
  return { code: (bytes[1] << 8) | bytes[2], reason };
}

function headerEntries(headers) {
  const entries = Array.from(headers.entries()).filter(([key]) => key !== 'set-cookie');
  const cookies = headers.getSetCookie?.() ?? headers.getAll?.('Set-Cookie') ??
    (headers.has('set-cookie') ? [headers.get('set-cookie')] : []);
  for (const cookie of cookies) entries.push(['set-cookie', cookie]);
  return entries;
}

const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host',
  // The WebSocket handshake is renegotiated on each side of the relay.
  'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-accept',
]);

function endToEndHeaders(entries) {
  const connectionHeaders = new Set(
    entries.flatMap(([name, value]) => name.toLowerCase() === 'connection'
      ? value.toLowerCase().split(',').map(token => token.trim()) : [])
  );
  return entries.filter(([name]) => {
    const key = name.toLowerCase();
    return !HOP_HEADERS.has(key) && !connectionHeaders.has(key);
  });
}

module.exports = {
  CHUNK_BYTES, ROUTE_BYTES, MAX_FRAME_BYTES, MAX_MESSAGE_BYTES, PROTOCOL, Kind,
  frame, headerFrame, readHeaders, routeFrame, readRoute, validFrame, headerEntries, endToEndHeaders,
  messageFrames, messageAssembler, closeFrame, readClose,
};
