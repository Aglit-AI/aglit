'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function fingerprint({ repoRoot = path.resolve(__dirname, '../../..'), env = process.env } = {}) {
  const hash = crypto.createHash('sha256');
  const keys = Object.keys(env).filter(key => /^(VITE_|AGLIT_VITE_)/.test(key) ||
    ['NODE_ENV', 'SERVER_PORT', 'AGLIT_LOCAL_DEV_BUILD', 'AGLIT_DEV_SERVER_PORT',
      'AGLIT_DEV_WITH_PUBLIC_API', 'AGLIT_LOCAL_PUBLIC_API_ORIGIN',
      'AGLIT_LOCAL_PUBLIC_API_PORT', 'PUBLIC_API_PORT', 'AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN'].includes(key)).sort();
  hash.update(JSON.stringify(keys.map(key => [key, env[key]])));
  // These are the files read by loadMonorepoEnv and Vite's production loadEnv.
  // Emit a digest only: environment files can contain operator credentials.
  for (const relative of ['.env.production', 'packages/desktop-app/.env',
    'packages/desktop-app/.env.local', 'packages/desktop-app/.env.production',
    'packages/desktop-app/.env.production.local']) {
    const file = path.join(repoRoot, relative);
    hash.update(relative);
    try { hash.update(fs.readFileSync(file)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; hash.update('missing'); }
  }
  return hash.digest('hex');
}
if (require.main === module) process.stdout.write(fingerprint() + '\n');
module.exports = { fingerprint };
