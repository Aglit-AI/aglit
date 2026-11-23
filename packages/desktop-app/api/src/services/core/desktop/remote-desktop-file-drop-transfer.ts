import type { WebRtcFileDropChunkV1, WebRtcInputMessage } from '@aglit-ai/types/device-control';

// HTTP-only transfer assembly after the original viewer/target authorization.
// Retained decoded buffers are reserved up front, including while final dispatch runs.
const CHUNK_BYTES = 1024 * 1024;
const MAX_BYTES = 16 * CHUNK_BYTES;
const MAX_RESERVED_BYTES = 32 * CHUNK_BYTES;
const TTL_MS = 120_000;
const IDLE_MS = 30_000;
type FileDrop = Extract<WebRtcInputMessage, { type: 'fileDrop' }>;
type Transfer = {
  scope: string; metadata: string; message: WebRtcFileDropChunkV1;
  chunks: Buffer[]; next: number; started: number; updated: number; bytes: number;
  dispatching: boolean;
};
const transfers = new Map<string, Transfer>();
const retired = new Map<string, number>();
let reserved = 0;
let cleanup: ReturnType<typeof setInterval> | undefined;
const fail = (): never => { throw Error('Invalid or unavailable versioned file transfer'); };
const retire = (key: string) => {
  const value = transfers.get(key);
  if (value) { reserved -= value.message.size; transfers.delete(key); }
  retired.set(key, Date.now());
};
const sweep = () => {
  const now = Date.now();
  for (const [key, value] of transfers)
    if (!value.dispatching && (now - value.started > TTL_MS || now - value.updated > IDLE_MS))
      retire(key);
  for (const [key, at] of retired) if (now - at > TTL_MS) retired.delete(key);
  if (!transfers.size && cleanup) { clearInterval(cleanup); cleanup = undefined; }
};
export function acceptFileDropChunk(
  employeeId: string, sessionId: string, message: WebRtcFileDropChunkV1,
  isCurrent: () => boolean
): { message: FileDrop; release: () => void } | null {
  sweep();
  const target = message.target;
  // These are laptop/app file transfers, never phone, browser, or peripheral input.
  if (!isCurrent() || target.registeredDeviceId ||
      !['desktop', 'app'].includes(target.streamType) ||
      target.chatSessionId !== sessionId || !target.webrtcSessionId) fail();
  const scope = JSON.stringify([employeeId, sessionId, target.webrtcSessionId]);
  const key = JSON.stringify([scope, message.transferId]);
  const reject = (): never => {
    // A concurrent duplicate must not release the original in-flight dispatch's budget.
    const existing=transfers.get(key);
    if (existing && !existing.dispatching) retire(key);
    return fail();
  };
  const m = message;
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(m.transferId) ||
      !Number.isSafeInteger(m.size) || m.size <= 48 * 1024 || m.size > MAX_BYTES ||
      !Number.isInteger(m.chunkCount) || m.chunkCount !== Math.ceil(m.size / CHUNK_BYTES) ||
      !Number.isInteger(m.chunkIndex) || m.chunkIndex < 0 || m.chunkIndex >= m.chunkCount ||
      typeof m.name !== 'string' || !m.name || m.name.length > 200 ||
      /[\/\\\x00-\x1f\x7f]/.test(m.name) || m.name === '.' || m.name === '..' ||
      m.mimeType !== undefined && (typeof m.mimeType !== 'string' || m.mimeType.length > 255) ||
      typeof m.dataBase64 !== 'string' || m.dataBase64.length > Math.ceil(CHUNK_BYTES / 3) * 4 ||
      m.dataBase64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(m.dataBase64) ||
      [m.x, m.y].some(v => v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) ||
      m.coordinateSystem !== undefined && !['viewport','window','display','screen'].includes(m.coordinateSystem))
    reject();
  if (retired.has(key)) fail();
  let transfer = transfers.get(key);
  if (transfer?.dispatching) fail();
  if (!transfer && (m.chunkIndex !== 0 || transfers.size >= 8 ||
      transfers.size + retired.size >= 256 ||
      [...transfers.values()].filter(t => t.scope === scope).length >= 2 ||
      reserved + m.size > MAX_RESERVED_BYTES)) fail();
  const expected = Math.min(CHUNK_BYTES, m.size - m.chunkIndex * CHUNK_BYTES);
  const bytes = Buffer.from(m.dataBase64, 'base64');
  if (bytes.length !== expected || bytes.toString('base64') !== m.dataBase64) reject();
  const metadata = JSON.stringify([m.name, m.mimeType ?? null, m.size, m.chunkCount,
    m.x ?? null, m.y ?? null, m.coordinateSystem ?? null, m.target]);
  if (!transfer) {
    transfer = { scope, metadata, message: { ...m, dataBase64: '' }, chunks: [], next: 0,
      started: Date.now(), updated: Date.now(), bytes: 0, dispatching: false };
    transfers.set(key, transfer); reserved += m.size;
    if (!cleanup) { cleanup = setInterval(sweep, 1000); cleanup.unref(); }
  }
  if (transfer.dispatching || transfer.metadata !== metadata || transfer.next !== m.chunkIndex) reject();
  transfer.chunks.push(bytes); transfer.next++; transfer.bytes += bytes.length; transfer.updated = Date.now();
  if (transfer.next !== m.chunkCount) return null;
  if (transfer.bytes !== m.size || !isCurrent()) reject();
  transfer.dispatching = true;
  const complete = Buffer.concat(transfer.chunks, m.size).toString('base64');
  transfer.chunks = [];
  return { message: { type: 'fileDrop', target, name: m.name,
    ...(m.mimeType ? { mimeType: m.mimeType } : {}), size: m.size, dataBase64: complete,
    ...(m.x !== undefined ? {x:m.x} : {}), ...(m.y !== undefined ? {y:m.y} : {}),
    ...(m.coordinateSystem ? {coordinateSystem:m.coordinateSystem} : {}) },
    release: () => retire(key) };
}

export function cancelFileDropTransfers(employeeId:string, sessionId:string, webrtcSessionId:string):void {
  const scope=JSON.stringify([employeeId,sessionId,webrtcSessionId]);
  for(const [key,value] of transfers) if(value.scope===scope&&!value.dispatching)retire(key);
  sweep();
}
