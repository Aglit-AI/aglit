'use strict';

// Vite's isolated checkout caches have stable, surface-specific URL prefixes.
// Keep legacy cache URLs working without treating arbitrary .cache files as UI assets.
function isWebAppViteDepPath(pathname) {
  return typeof pathname === 'string' && (
    pathname.startsWith('/node_modules/.vite-web-app/') ||
    pathname.startsWith('/.cache/vite/app/deps/')
  );
}

function isDesktopViteDepPath(pathname) {
  return typeof pathname === 'string' && (
    pathname.startsWith('/node_modules/.vite-desktop/') ||
    pathname.startsWith('/.cache/vite/desktop/deps/')
  );
}

module.exports = { isWebAppViteDepPath, isDesktopViteDepPath };