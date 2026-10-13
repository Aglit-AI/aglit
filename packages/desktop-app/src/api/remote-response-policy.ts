/** Validate the encrypted wire contract before exposing successful remote responses. */
export async function requireEncryptedRemoteResponse(
  response: Response, isEnvelope: (value: unknown) => boolean
): Promise<Response> {
  if (!response.ok || response.status === 204 || response.status === 205) return response;
  if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    let pending = '';
    const check = (line: string): string => {
      if (line.startsWith('data:')) {
        let value: unknown;
        try { value = JSON.parse(line.slice(5).trim()); }
        catch { throw new Error('Unencrypted remote event refused'); }
        if (!isEnvelope(value)) throw new Error('Unencrypted remote event refused');
      }
      return line;
    };
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        if (pending.length > 16 * 1024 * 1024) throw new Error('Remote event exceeds size limit');
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          controller.enqueue(encoder.encode(check(pending.slice(0, end)) + '\n'));
          pending = pending.slice(end + 1);
        }
      },
      flush(controller) {
        pending += decoder.decode();
        if (pending) controller.enqueue(encoder.encode(check(pending)));
      },
    }));
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  const payload = await response.clone().json().catch(() => null);
  if (!isEnvelope(payload)) throw new Error('Unencrypted remote response refused');
  return response;
}
