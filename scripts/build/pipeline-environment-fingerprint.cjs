'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Nx runtime inputs print only a digest; never expose operator environment values.
function fingerprint(surface, { root = path.resolve(__dirname, '../..'), env = process.env } = {}) {
  if (!['toolchain', 'web-app', 'public-api', 'desktop-app'].includes(surface)) {
    throw Error('Unknown build surface');
  }
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify({ schema: 1, node: process.version,
    platform: process.platform, arch: process.arch }));
  if (surface !== 'toolchain') {
    const keys = Object.keys(env).filter(key => /^(VITE_|AGLIT_VITE_)/.test(key) ||
      ['NODE_ENV', 'SERVER_PORT', 'PUBLIC_API_URL', 'PUBLIC_API_PORT',
        'AGLIT_LOCAL_DEV_BUILD', 'AGLIT_DEV_SERVER_PORT', 'AGLIT_DEV_WITH_PUBLIC_API',
        'AGLIT_LOCAL_PUBLIC_API_ORIGIN', 'AGLIT_LOCAL_PUBLIC_API_PORT',
        'AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN', 'AGLIT_BUILD_RUNTIME_RELEASE',
        'AGLIT_RUNTIME_RELEASE_PUBLIC_KEY', 'AGLIT_ELECTRON_SOURCEMAP',
        'AGLIT_SKIP_ELECTRON_TYPE_CHECK', 'AGLIT_SKIP_API_DECLARATIONS',
        'AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON'].includes(key)).sort();
    hash.update(JSON.stringify(keys.map(key => [key, env[key]])));
    for (const relative of ['.env.production', ...['.env', '.env.local', '.env.production',
      '.env.production.local'].map(name => `packages/${surface}/${name}`)]) {
      hash.update(relative);
      try { hash.update(fs.readFileSync(path.join(root, relative))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; hash.update('missing'); }
    }
  }
  return hash.digest('hex');
}
if (require.main === module) process.stdout.write(fingerprint(process.argv[2]) + '\n');
module.exports = { fingerprint };
