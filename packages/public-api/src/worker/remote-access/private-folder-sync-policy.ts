/** File bytes and source manifests must never use the development public-route
 * fallback. Reuse the private transport and authenticated human-owner boundary. */
export function isPrivateFolderSyncOperation(path: string): boolean {
  let normalized = path.split('?')[0].replace(/\/+$/, '');
  for (let depth = 0; depth < 3; depth++) {
    if (/^\/(?:remote-access\/api\/)?agents\/[^/]+\/folder-sync\/(?:manifest|blocks)$/i.test(normalized)) return true;
    try { const decoded = decodeURIComponent(normalized); if (decoded === normalized) break; normalized = decoded; }
    catch { break; }
  }
  return false;
}
