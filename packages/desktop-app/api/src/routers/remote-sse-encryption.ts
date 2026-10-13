import { StringDecoder } from 'node:string_decoder';

/** Encrypt complete SSE events, even when writes split JSON or UTF-8 characters. */
export function createEncryptedSseEncoder(
  encrypt: (payload: unknown) => unknown,
  maximumPendingBytes = 8 * 1024 * 1024
) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const encode = (event: string): string => {
    if (Buffer.byteLength(event) > maximumPendingBytes) {
      throw new Error('Encrypted SSE event exceeds the pending byte limit');
    }
    const lines = event.split(/\r?\n/);
    const payload: { _aglitSse: 2; data?: unknown; event?: string; id?: string; retry?: number } = {
      _aglitSse: 2,
    };
    const data: string[] = [];
    for (const line of lines) {
      if (line.startsWith(':')) continue;
      const separator = line.indexOf(':');
      const field = separator < 0 ? line : line.slice(0, separator);
      const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
      if (field === 'data') data.push(value);
      else if (field === 'event') payload.event = value;
      else if (field === 'id' && !value.includes('\0')) payload.id = value;
      else if (field === 'retry' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
        payload.retry = Number(value);
    }
    if (data.length) {
      const text = data.join('\n');
      try {
        payload.data = JSON.parse(text);
      } catch {
        payload.data = text;
      }
    }
    if (Object.keys(payload).length === 1)
      return `:${' '.repeat(Math.min(event.length, maximumPendingBytes))}\n\n`;
    return `data: ${JSON.stringify(encrypt(payload))}\n\n`;
  };
  const drain = (): string[] => {
    const output: string[] = [];
    let separator: RegExpExecArray | null;
    while ((separator = /\r?\n\r?\n/.exec(pending))) {
      const frame = pending.slice(0, separator.index);
      pending = pending.slice(separator.index + separator[0].length);
      output.push(encode(frame));
    }
    if (Buffer.byteLength(pending) > maximumPendingBytes) {
      throw new Error('Encrypted SSE event exceeds the pending byte limit');
    }
    return output;
  };
  return {
    push(chunk: string | Uint8Array): string[] {
      pending += decoder.write(Buffer.from(chunk));
      return drain();
    },
    finish(): string[] {
      pending += decoder.end();
      const output = drain();
      if (pending) output.push(encode(pending));
      pending = '';
      return output;
    },
  };
}
