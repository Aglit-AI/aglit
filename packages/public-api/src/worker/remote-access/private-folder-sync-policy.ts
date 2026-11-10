/** Automerge synchronization messages must never use the development public-route
 * fallback. Reuse the private transport and authenticated human-owner boundary. */
export function isPrivateFolderSyncOperation(path: string): boolean {
  let normalized = path.split('?')[0].replace(/\/+$/, '');
  for (let depth = 0; depth < 3; depth++) {
    if (/^\/(?:remote-access\/api\/)?agents\/[^/]+\/folder-sync\/exchange$/i.test(normalized)) return true;
    try { const decoded = decodeURIComponent(normalized); if (decoded === normalized) break; normalized = decoded; }
    catch { break; }
  }
  return false;
}

/** Keep the gateway alive for the sync client's existing 60-second exchange.
 * Initial inventory and queued filesystem work can exceed the ordinary deadline.
 */
export function folderSyncExchangeTimeoutMs(method: string, path: string, fallback: number): number {
  return method.toUpperCase() === 'POST' && isPrivateFolderSyncOperation(path) ? 75_000 : fallback;
}
