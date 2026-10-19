#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
for (const name of [pkg.main, pkg.types, 'dist/schema/api.openapi.yaml', 'dist/schema/tools-api.openapi.yaml']) {
  if (!fs.statSync(path.join(root, name), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('SDK build output missing; run pnpm run build before deploy');
  }
}
// Deploy the version committed in package.json. Release versioning precedes build.
const result = spawnSync('pnpm', ['publish', '--access', 'public', ...process.argv.slice(2)], {
  cwd: root, stdio: 'inherit', shell: process.platform === 'win32',
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
