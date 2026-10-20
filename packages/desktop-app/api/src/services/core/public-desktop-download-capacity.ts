import fs from 'node:fs';

// Keep the same decimal reserve as native Pipeline admission. Existing-byte
// checksum reads do not allocate and deliberately do not call this guard.
export function assertDesktopDownloadCapacity(directory: string, additionalBytes = 0): void {
  if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0) throw Error('Bounded public download required');
  const space = fs.statfsSync(directory, { bigint: true });
  if (space.bavail < 0n || space.bsize <= 0n ||
      space.bavail * space.bsize < 10_000_000_000n + BigInt(additionalBytes)) {
    throw Error('Public update is waiting for download capacity');
  }
}
