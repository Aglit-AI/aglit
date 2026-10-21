'use strict';

const path = require('node:path');

const portKeys = {
  desktop: ['AGLIT_LOCAL_DESKTOP_VITE_PORT', 'VITE_DESKTOP_APP_PORT'],
  app: ['AGLIT_LOCAL_APP_VITE_PORT', 'VITE_APP_PORT'],
  web: ['AGLIT_LOCAL_WEB_VITE_PORT', 'VITE_WEB_APP_PORT'],
};

/** Bind source, environment files and writable dependency caches to this checkout. */
function resolveViteWorktreeConfig(packageRoot, surface, env, defaultPort) {
  if (!path.isAbsolute(packageRoot) || !Object.hasOwn(portKeys, surface)) {
    throw new Error('Vite requires an absolute package root and a known surface');
  }
  const selectedKey = portKeys[surface].find(key => String(env[key] || '').trim());
  const candidate = String(selectedKey ? env[selectedKey] : defaultPort).trim();
  if (!/^\d+$/.test(candidate) || Number(candidate) < 1 || Number(candidate) > 65535) {
    throw new Error(`Invalid Vite port for ${surface}: ${selectedKey || 'defaultPort'}`);
  }
  const root = path.resolve(packageRoot);
  return {
    root,
    envDir: env.AGLIT_PIPELINE_SOURCE_COMMIT===undefined ? root : false,
    cacheDir: path.join(root, '.cache', 'vite', surface),
    server: { port: Number(candidate), strictPort: true },
  };
}

module.exports = { resolveViteWorktreeConfig };
