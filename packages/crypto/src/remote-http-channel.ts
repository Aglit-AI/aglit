import { createRemoteFrameDecoder, unwrapRemoteResponse } from './remote-channel-binding';

export type RemoteHttpResponseCrypto = {
  requestNonce: string;
  isEnvelope: (value: unknown) => boolean;
  decrypt: (envelope: any) => unknown | Promise<unknown>;
};
const refused = (): never => { throw new Error('Unauthenticated remote response refused'); };
const cleanHeaders = (response: Response): Headers => {
  const headers = new Headers(response.headers);
  headers.delete('x-aglit-encrypted');
  headers.delete('content-length');
  headers.delete('content-encoding');
  return headers;
};

/** Transport adapter: application code receives only authenticated response payloads.
 * Auth/bootstrap responses must use their separate, identity-verifying path.
 * Failed requests may carry metadata-free plaintext auth errors; successful responses
 * never have a plaintext/empty-body exception, including 204 and 205.
 */
export async function decodeRemoteHttpResponse(
  response: Response, crypto: RemoteHttpResponseCrypto
): Promise<Response> {
  const status = response.status;
  const decodeEnvelope = async (value: unknown) => {
    if (!crypto.isEnvelope(value)) return refused();
    return crypto.decrypt(value);
  };
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    if (!response.ok || !response.body) return refused();
    const records = createRemoteFrameDecoder({channel:'http',direction:'response',requestNonce:crypto.requestNonce,httpStatus:status});
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    let pending = '';
    const decodeLine = async (line: string): Promise<string> => {
      if (!line.startsWith('data:')) {
        // Transport heartbeat only. Unauthenticated SSE id/event/retry fields must
        // not influence application state; event metadata belongs in the payload.
        return line.startsWith(':') || !line.trim() ? line : '';
      }
      let value: unknown;
      try { value = JSON.parse(line.slice(5).trim()); } catch { return refused(); }
      const result = records.accept(await decodeEnvelope(value));
      return result.done ? '' : 'data: ' + JSON.stringify(result.payload);
    };
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        pending += decoder.decode(chunk, {stream:true});
        if (pending.length > 16 * 1024 * 1024) return refused();
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const line = await decodeLine(pending.slice(0,end).replace(/\r$/, ''));
          controller.enqueue(encoder.encode(line + '\n'));
          pending = pending.slice(end+1);
        }
      },
      async flush(controller) {
        pending += decoder.decode();
        if (pending) controller.enqueue(encoder.encode(await decodeLine(pending.replace(/\r$/, ''))));
        records.assertComplete();
      },
    }));
    return new Response(stream,{status,statusText:response.statusText,headers:cleanHeaders(response)});
  }
  let value: unknown;
  try { value = await response.clone().json(); } catch { if (!response.ok) return response; return refused(); }
  if (!crypto.isEnvelope(value)) { if (!response.ok) return response; return refused(); }
  const payload = unwrapRemoteResponse<any>(await decodeEnvelope(value),crypto.requestNonce,status);
  const headers = cleanHeaders(response);
  if (payload?._binary === true && payload.encoding === 'base64' && typeof payload.data === 'string') {
    const bytes = Uint8Array.from(atob(payload.data),(char)=>char.charCodeAt(0));
    headers.set('Content-Type',typeof payload.contentType === 'string' ? payload.contentType : 'application/octet-stream');
    if (typeof payload.cacheControl === 'string') headers.set('Cache-Control',payload.cacheControl);
    return new Response(bytes,{status,statusText:response.statusText,headers});
  }
  headers.set('Content-Type','application/json');
  return new Response(JSON.stringify(payload ?? null),{status,statusText:response.statusText,headers});
}
