/** Annex-B H.264 access units from the native iPhone/Android wire. */

export function splitAnnexBNals(data: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  let index = 0;
  const startAt = (from: number): { at: number; size: number } | null => {
    for (let cursor = from; cursor + 2 < data.length; cursor += 1) {
      if (data[cursor] !== 0 || data[cursor + 1] !== 0) continue;
      if (data[cursor + 2] === 1) return { at: cursor, size: 3 };
      if (cursor + 3 < data.length && data[cursor + 2] === 0 && data[cursor + 3] === 1) {
        return { at: cursor, size: 4 };
      }
    }
    return null;
  };
  let current = startAt(0);
  while (current) {
    const payloadStart = current.at + current.size;
    const next = startAt(payloadStart);
    const payloadEnd = next ? next.at : data.length;
    if (payloadEnd > payloadStart) nals.push(data.subarray(payloadStart, payloadEnd));
    current = next;
    index += 1;
    if (index > 1024) break;
  }
  return nals;
}

export function nalsToLengthPrefixed(nals: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const nal of nals) total += 4 + nal.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const nal of nals) {
    out[offset] = (nal.length >>> 24) & 0xff;
    out[offset + 1] = (nal.length >>> 16) & 0xff;
    out[offset + 2] = (nal.length >>> 8) & 0xff;
    out[offset + 3] = nal.length & 0xff;
    out.set(nal, offset + 4);
    offset += 4 + nal.length;
  }
  return out;
}

export function avcCFromSpsPps(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  if (sps.length < 4 || sps.length > 0xffff || pps.length < 1 || pps.length > 0xffff) {
    throw new Error('Invalid H.264 parameter sets');
  }
  const out = new Uint8Array(11 + sps.length + pps.length);
  out[0] = 1;
  out[1] = sps[1];
  out[2] = sps[2];
  out[3] = sps[3];
  out[4] = 0xff;
  out[5] = 0xe1;
  out[6] = (sps.length >> 8) & 0xff;
  out[7] = sps.length & 0xff;
  out.set(sps, 8);
  const offset = 8 + sps.length;
  out[offset] = 1;
  out[offset + 1] = (pps.length >> 8) & 0xff;
  out[offset + 2] = pps.length & 0xff;
  out.set(pps, offset + 3);
  return out;
}

export function findSpsPps(nals: Uint8Array[]): { sps: Uint8Array; pps: Uint8Array } | null {
  let sps: Uint8Array | undefined;
  let pps: Uint8Array | undefined;
  for (const nal of nals) {
    const type = nal[0] & 0x1f;
    if (type === 7) sps = nal;
    if (type === 8) pps = nal;
  }
  return sps && pps ? { sps, pps } : null;
}
