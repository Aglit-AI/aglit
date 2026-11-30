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
  // Apply an in-process revocation immediately instead of waiting for the watcher.
  revocationIndexes.get(profile)?.revoked.add(path.basename(marker));
}

/** In-memory index of revoked markers per profile, kept current by a directory watcher.
 * Stream signaling checks every session on every request; the index answers without a
 * filesystem call. A missing or failed watcher falls back to the direct marker check. */
type RevocationIndex = { revoked: Set<string>; healthy: boolean };
const revocationIndexes = new Map<string, RevocationIndex | null>();

function revocationIndex(profile: string): RevocationIndex | null {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null;
  const cached = revocationIndexes.get(profile);
  if (cached !== undefined) return cached && cached.healthy ? cached : null;
  const directory = path.dirname(markerPath(profile, 'probe'));
  let index: RevocationIndex | null = null;
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const created: RevocationIndex = { revoked: new Set(), healthy: true };
    const rescan = () => {
      try { created.revoked = new Set(fs.readdirSync(directory)); }
      catch { created.healthy = false; }
    };
    const watcher = fs.watch(directory, { persistent: false }, () => rescan());
    watcher.on('error', () => { created.healthy = false; try { watcher.close(); } catch { /* closed */ } });
    // Scan after the watcher starts so no marker created in between is missed.
    rescan();
    index = created;
  } catch {
    index = null;
  }
  revocationIndexes.set(profile, index);
  return index && index.healthy ? index : null;
}

export function isRemoteClientLeaseRevoked(profile: string, sessionId: string): boolean {
  const marker = markerPath(profile, sessionId);
  const index = revocationIndex(profile);
  if (index?.revoked.has(path.basename(marker))) return true;
  if (index) return false;
  try { fs.accessSync(marker); return true; }
  catch (error) {
    // A failed security read must never restore a cached stream grant.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
