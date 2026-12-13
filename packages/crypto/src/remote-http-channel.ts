import { base64ToArrayBuffer } from './remote-base64';
import { createRemoteFrameDecoder, unwrapRemoteResponse } from './remote-channel-binding';

export type RemoteHttpResponseCrypto = {
  requestNonce: string;
  binaryRepresentation?: 'body' | 'json';
  isEnvelope: (value: unknown) => boolean;
  decrypt: (envelope: any) => unknown | Promise<unknown>;
};
export type RemoteSseEvent = {
  _aglitSse: 2;
  data?: unknown;
  event?: string;
  id?: string;
  retry?: number;
};
/** Restore only metadata protected inside the channel's authenticated record. */
export function formatRemoteSseEvent(payload: unknown): string {
  const event = payload as Partial<RemoteSseEvent> | null;
  if (!event || typeof event !== 'object' || event._aglitSse !== 2) {
    return 'data: ' + JSON.stringify(payload);
  }
  const lines: string[] = [];
  if (event.event !== undefined) {
    if (
      typeof event.event !== 'string' ||
      /[\r\n\0]/.test(event.event) ||
      event.event.length > 1024
    )
      return refused();
    lines.push('event: ' + event.event);
  }
  if (event.id !== undefined) {
    if (typeof event.id !== 'string' || /[\r\n\0]/.test(event.id) || event.id.length > 8192)
      return refused();
    lines.push('id: ' + event.id);
  }
  if (event.retry !== undefined) {
    if (!Number.isSafeInteger(event.retry) || event.retry < 0 || event.retry > 2147483647)
      return refused();
    lines.push('retry: ' + event.retry);
  }
  if (Object.prototype.hasOwnProperty.call(event, 'data'))
    lines.push('data: ' + JSON.stringify(event.data));
  return lines.join('\n');
}
const refused = (): never => {
  throw new Error('Unauthenticated remote response refused');
};
// Wire headers are relay-controlled. Reconstruct representation metadata from the
// authenticated payload; never forward filename, redirect, cache or origin hints.
const cleanHeaders = (): Headers => new Headers({ 'Cache-Control': 'no-store' });
// A failed plaintext response is relay-controlled, so its text never reaches the
// UI. Only the status picks one of these fixed, locally written explanations.
const REJECTION_BY_STATUS: Array<[(status: number) => boolean, string, string]> = [
  [s => s === 401 || s === 403, 'not_authorized', 'This device connection needs to be verified again.'],
  [s => s === 404, 'not_found', 'This item is not available on the device.'],
  [s => s === 408 || s === 429, 'busy', 'The device is busy. Retry shortly.'],
  [s => s === 503, 'temporarily_unavailable', 'The device connection is temporarily unavailable. Retry shortly.'],
  [s => s === 502 || s === 504 || (s >= 520 && s <= 530), 'device_unreachable',
    'The device is not reachable right now. Check that Aglit is running on it, then retry.'],
];
export function remoteChannelRejection(status: number): { error: string; code: string; message: string } {
  const [, code, message] = REJECTION_BY_STATUS.find(([matches]) => matches(status)) ??
    [null, 'rejected', 'The device connection rejected this request.'];
  return { error: 'Remote channel request rejected', code, message };
}
const rejected = (status: number): Response =>
  new Response(JSON.stringify(remoteChannelRejection(status)), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

/** Transport adapter: application code receives only authenticated response payloads.
 * Auth/bootstrap responses must use their separate, identity-verifying path.
 * Failed requests may carry metadata-free plaintext auth errors; successful responses
 * never have a plaintext/empty-body exception, including 204 and 205.
 */
export async function decodeRemoteHttpResponse(
  response: Response,
  crypto: RemoteHttpResponseCrypto
): Promise<Response> {
  const status = response.status;
  const decodeEnvelope = async (value: unknown) => {
    if (!crypto.isEnvelope(value)) return refused();
    return crypto.decrypt(value);
  };
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    if (!response.ok || !response.body) return refused();
    const records = createRemoteFrameDecoder({
      channel: 'http',
      direction: 'response',
      requestNonce: crypto.requestNonce,
      httpStatus: status,
    });
    const decoder = new TextDecoder(),
      encoder = new TextEncoder();
    let pending = '';
    const decodeLine = async (line: string): Promise<string> => {
      if (!line.startsWith('data:')) {
        // Transport heartbeat only. Unauthenticated SSE id/event/retry fields must
        // not influence application state; event metadata belongs in the payload.
        return line.startsWith(':') || !line.trim() ? line : '';
      }
      let value: unknown;
      try {
        value = JSON.parse(line.slice(5).trim());
      } catch {
        return refused();
      }
      const result = records.accept(await decodeEnvelope(value));
      return result.done ? '' : formatRemoteSseEvent(result.payload);
    };
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        async transform(chunk, controller) {
          pending += decoder.decode(chunk, { stream: true });
          if (pending.length > 16 * 1024 * 1024) return refused();
          let end: number;
          while ((end = pending.indexOf('\n')) >= 0) {
            const line = await decodeLine(pending.slice(0, end).replace(/\r$/, ''));
            controller.enqueue(encoder.encode(line + '\n'));
            pending = pending.slice(end + 1);
          }
        },
        async flush(controller) {
          pending += decoder.decode();
          if (pending)
            controller.enqueue(encoder.encode(await decodeLine(pending.replace(/\r$/, ''))));
          records.assertComplete();
        },
      })
    );
    return new Response(stream, {
      status,
      headers: new Headers({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }),
    });
  }
  let value: unknown;
  try {
    // Consume the envelope once. Cloning queues a second copy of the entire encrypted file.
    value = await response.json();
  } catch {
    if (!response.ok) return rejected(status);
    return refused();
  }
  if (!crypto.isEnvelope(value)) {
    if (!response.ok) return rejected(status);
    return refused();
  }
  const payload = unwrapRemoteResponse<any>(
    await decodeEnvelope(value),
    crypto.requestNonce,
    status
  );
  const headers = cleanHeaders();
  if (
    crypto.binaryRepresentation !== 'json' &&
    payload?._binary === true &&
    payload.encoding === 'base64' &&
    typeof payload.data === 'string'
  ) {
    const bytes = base64ToArrayBuffer(payload.data);
    headers.set(
      'Content-Type',
      typeof payload.contentType === 'string' ? payload.contentType : 'application/octet-stream'
    );
    if (typeof payload.contentDisposition === 'string')
      headers.set('Content-Disposition', payload.contentDisposition);
    else if (typeof payload.filename === 'string')
      headers.set(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(payload.filename)}`
      );
    return new Response(bytes, { status, headers });
  }
  headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(payload ?? null), { status, headers });
}
