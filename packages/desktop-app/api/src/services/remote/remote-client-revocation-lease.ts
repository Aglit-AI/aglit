import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const markerPath = (profile: string, sessionId: string) => path.join(profile, 'security',
  'revoked-client-leases', createHash('sha256').update(sessionId).digest('hex'));

/** Deny-only projection for synchronous native stream readers in other processes.
 * The session/key revocation in unified storage remains the authority. */
export function markRemoteClientLeaseRevoked(profile: string, sessionId: string): void {
  const marker = markerPath(profile, sessionId);
  fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
  try {
    const fd = fs.openSync(marker, 'wx', 0o600);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

export function isRemoteClientLeaseRevoked(profile: string, sessionId: string): boolean {
  try { fs.accessSync(markerPath(profile, sessionId)); return true; }
  catch (error) {
    // A failed security read must never restore a cached stream grant.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
