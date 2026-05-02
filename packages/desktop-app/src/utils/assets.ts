import { getRemoteRuntime } from '../config/remote-runtime';

function isRemoteAssetSurface(): boolean {
  if (typeof window === 'undefined') return false;

  const pathname = window.location?.pathname || '';
  return (
    getRemoteRuntime().enabled || pathname.startsWith('/chats') || pathname.startsWith('/devices/')
  );
}

export function getAssetPath(fileName: string): string {
  // Bundled frontend assets should stay root-relative on remote surfaces so they can be served
  // directly from the public app origin/CDN instead of flowing through scoped API routes.
  if (isRemoteAssetSurface()) {
    if (!fileName) {
      return '/';
    }
    const cleanFileName = fileName.startsWith('/') ? fileName.slice(1) : fileName;
    return `/${cleanFileName}`;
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
