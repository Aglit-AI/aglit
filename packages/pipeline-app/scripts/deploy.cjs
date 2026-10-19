#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
// The authenticated Pipeline UI is served by Public API; publish its built assets.
if (process.argv.length !== 2) {
  console.error('Run pnpm run build, then pnpm run deploy. Pipeline ships with Public API.');
  process.exitCode = process.argv.includes('--help') ? 0 : 1;
} else {
  const command = nativePackageManager('pnpm');
  const result = spawnSync(command.executable, [...command.args, '--dir', path.resolve(__dirname, '../../public-api'), 'run', 'deploy'], { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
