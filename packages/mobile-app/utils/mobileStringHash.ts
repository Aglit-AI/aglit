import { sha256 } from '@noble/hashes/sha256';

/** Hash complete UTF-8 bytes in JS: the iOS NSString bridge truncates NUL separators. */
export function mobileStringHash(value: string): string {
  const encoded = encodeURIComponent(value), bytes: number[] = [];
  for (let index = 0; index < encoded.length; index++) {
    if (encoded[index] === '%') { bytes.push(parseInt(encoded.slice(index + 1, index + 3), 16)); index += 2; }
    else bytes.push(encoded.charCodeAt(index));
  }
  return Array.from(sha256(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
