// Uint8Array.from on a string can materialize an array of characters large enough
// to crash the renderer on a single file. Decode directly into a byte buffer.
export function base64ToArrayBuffer(value: string): ArrayBuffer {
  const { fromBase64 } = Uint8Array as typeof Uint8Array & {
    fromBase64?: (input: string) => Uint8Array<ArrayBuffer>;
  };
  if (fromBase64) return fromBase64(value).buffer;
  const binary = atob(value);
  const length = binary.length;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}
