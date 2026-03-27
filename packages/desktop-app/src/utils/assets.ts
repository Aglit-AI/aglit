/**
 * Get the remote chat mode scope prefix.
 * Returns the prefix for remote-access paths, or null if not in remote mode.
 */
function getRemoteScopePrefix(): string | null {
  if (typeof window === 'undefined') return null;

  const pathname = window.location?.pathname || '';
  if (pathname.startsWith('/remote-access/public')) {
    return '/remote-access/public';
  }
  if (pathname.startsWith('/remote-access/workspaces')) {
    return '/remote-access/workspaces';
  }
  if (pathname.startsWith('/remote-access/user')) {
    return '/remote-access/user';
  }

  const remoteScope = (window as any).__REMOTE_CHAT_SCOPE__;
  if (remoteScope === 'workspace') {
    return '/remote-access/workspaces';
  }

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

  // In local/desktop mode, resolve against the current location so it works for
  // http(s) dev servers and file:// URLs on Windows.
  if (!fileName) {
    return '/';
  }
  const cleanFileName = fileName.startsWith('/') ? fileName.slice(1) : fileName;
  if (typeof window !== 'undefined' && window.location?.href) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleanFileName)) {
      return cleanFileName;
    }
    try {
      return new URL(cleanFileName, window.location.href).toString();
    } catch {
      // Fall through to path-based fallback.
    }
  }
  return `/${cleanFileName}`;
}
