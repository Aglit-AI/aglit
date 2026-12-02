const CHUNK_BYTES = 65_536;
const ROUTE_BYTES = 36;
const MAX_FRAME_BYTES = 1 + CHUNK_BYTES;
const PROTOCOL = 'aglit-http-relay-v1';
const Kind = Object.freeze({ headers: 1, data: 2, ack: 3, end: 4, cancel: 5 });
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
  return bytes.byteLength > 0 && bytes.byteLength <= MAX_FRAME_BYTES &&
    (bytes[0] === Kind.headers || bytes[0] === Kind.data
      ? bytes.byteLength > 1
      : bytes.byteLength === 1 && [Kind.ack, Kind.end, Kind.cancel].includes(bytes[0]));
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
  CHUNK_BYTES, ROUTE_BYTES, MAX_FRAME_BYTES, PROTOCOL, Kind,
  frame, headerFrame, readHeaders, routeFrame, readRoute, validFrame, headerEntries, endToEndHeaders,
};
