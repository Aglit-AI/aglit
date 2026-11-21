import { getRemoteRuntime } from '../config/remote-runtime';
import { isRemoteBrowserRoutePath } from '../config/remote-route-paths';

function isRemoteAssetSurface(): boolean {
  if (typeof window === 'undefined') return false;

  const pathname = window.location?.pathname || '';
  return getRemoteRuntime().enabled || isRemoteBrowserRoutePath(pathname);
}

export function getAssetPath(fileName: string): string {
  if (isRemoteAssetSurface()) {
    if (!fileName) {
      return '/remote-access/';
    }
    const cleanFileName = fileName.startsWith('/') ? fileName.slice(1) : fileName;
    return `/remote-access/${cleanFileName}`;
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
