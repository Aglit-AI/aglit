import fs from 'node:fs';

// Account for each new allocation with the guest installer's runtime headroom,
// rather than importing the separate native build reserve.
export function assertDesktopUpdateAllocationCapacity(directory: string, additionalBytes: number,
  stage: 'download' | 'archive copy' | 'extraction'): void {
  if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0 || !['download', 'archive copy', 'extraction'].includes(stage)) throw Error('Bounded public update allocation required');
  const required = 256n * 1024n ** 2n + BigInt(additionalBytes);
  let free: bigint;
  try {
    const space = fs.statfsSync(directory, { bigint: true });
    if (typeof space.bavail !== 'bigint' || typeof space.bsize !== 'bigint' || space.bavail < 0n || space.bsize <= 0n) throw Error('Invalid storage observation');
    free = space.bavail * space.bsize;
  } catch {
    throw Error(`Public update ${stage} storage is unavailable on this computer`);
  }
  if (free < required) {
    const mib = 1024n ** 2n;
    throw Error(`Public update ${stage} needs ${(required + mib - 1n) / mib} MiB free on this computer; ${free / mib} MiB is available`);
  }
}

// Existing-byte checksum reads deliberately bypass allocation admission.
export function assertDesktopDownloadCapacity(directory: string, additionalBytes = 0): void {
  assertDesktopUpdateAllocationCapacity(directory, additionalBytes, 'download');
}

/** Inventory only the bounded central directory of the held, verified ZIP.
 * Native extraction/signature checks remain authoritative for its payload. */
export function publicDesktopZipExpandedBytes(fd: number, archiveBytes: number): number {
  const invalid = (): never => { throw Error('Public update ZIP allocation metadata is invalid'); };
  if (!Number.isSafeInteger(fd) || fd < 0 || !Number.isSafeInteger(archiveBytes) || archiveBytes < 22 || fs.fstatSync(fd).size !== archiveBytes) invalid();
  const read = (offset: number, bytes: number): Buffer => {
    if (offset < 0 || bytes < 0 || offset + bytes > archiveBytes) invalid();
    const buffer = Buffer.alloc(bytes);
    let count = 0;
    while (count < bytes) {
      const next = fs.readSync(fd, buffer, count, bytes - count, offset + count);
      if (!next) invalid();
      count += next;
    }
    return buffer;
  };
  const tailOffset = Math.max(0, archiveBytes - 65557), tail = read(tailOffset, archiveBytes - tailOffset);
  let end = tail.length - 22;
  while (end >= 0 && (tail.readUInt32LE(end) !== 0x06054b50 || end + 22 + tail.readUInt16LE(end + 20) !== tail.length)) end--;
  if (end < 0) invalid();
  const entries = tail.readUInt16LE(end + 10), size = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16);
  if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6) || tail.readUInt16LE(end + 8) !== entries ||
      !entries || entries === 0xffff || size === 0xffffffff || start === 0xffffffff || start + size !== tailOffset + end) invalid();
  let cursor = start, expanded = 0;
  for (let index = 0; index < entries; index++) {
    if (cursor + 46 > start + size) invalid();
    const header = read(cursor, 46);
    if (header.readUInt32LE(0) !== 0x02014b50 || header.readUInt16LE(34)) invalid();
    const compressed = header.readUInt32LE(20), bytes = header.readUInt32LE(24), local = header.readUInt32LE(42);
    const name = header.readUInt16LE(28), extra = header.readUInt16LE(30), comment = header.readUInt16LE(32);
    if (!name || compressed === 0xffffffff || bytes === 0xffffffff || local === 0xffffffff ||
        cursor + 46 + name + extra + comment > start + size || local + 30 > start) invalid();
    const fields = read(cursor + 46 + name, extra);
    for (let at = 0; at < extra;) {
      if (at + 4 > extra || fields.readUInt16LE(at) === 1) invalid(); // ZIP64 requires separate admission.
      const length = fields.readUInt16LE(at + 2);
      if (at + 4 + length > extra) invalid();
      at += 4 + length;
    }
    const localHeader = read(local, 30);
    if (localHeader.readUInt32LE(0) !== 0x04034b50 ||
        localHeader.readUInt32LE(18) === 0xffffffff || localHeader.readUInt32LE(22) === 0xffffffff ||
        local + 30 + localHeader.readUInt16LE(26) + localHeader.readUInt16LE(28) + compressed > start) invalid();
    expanded += bytes;
    if (expanded > 8 * 1024 ** 3) invalid();
    cursor += 46 + name + extra + comment;
  }
  if (cursor !== start + size) invalid();
  return expanded;
}
