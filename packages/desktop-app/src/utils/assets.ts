/**
 * Get the remote chat mode scope prefix.
 * Returns the prefix for remote-access paths, or null if not in remote mode.
 */
function getRemoteScopePrefix(): string | null {
  if (typeof window === 'undefined') return null;

  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'user') {
    return '/remote-access/user';
  }
  if (chatMode === 'public') {
    return '/remote-access/public';
  }

  return null;
}

export function getAssetPath(fileName: string): string {
  const remotePrefix = getRemoteScopePrefix();

  // In remote mode, assets are served under the scope prefix (e.g., /remote-access/user/)
  if (remotePrefix) {
    if (!fileName) {
      return `${remotePrefix}/`;
    }
    const cleanFileName = fileName.startsWith('/') ? fileName.slice(1) : fileName;
    return `${remotePrefix}/${cleanFileName}`;
  }

  // In local/desktop mode, use absolute paths for reliable resolution
  // The Vite base URL './' can cause issues when resolved against certain contexts
  // (e.g., 'http:' protocol without host), so we normalize to '/' prefix
  if (!fileName) {
    return '/';
  }
  const cleanFileName = fileName.startsWith('/') ? fileName.slice(1) : fileName;
  return `/${cleanFileName}`;
}
