#!/usr/bin/env node

const { existsSync } = require('fs');
const { spawnSync } = require('child_process');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const apiDistIndex = path.join(projectRoot, 'packages', 'desktop-app', 'api', 'dist', 'index.js');

function buildApiPackage() {
  console.log('[ensure-api-build] Building @aglit-ai/api...');
  const result = spawnSync('npm', ['run', 'build', '--workspace=@aglit-ai/api'], {
    stdio: 'inherit',
    cwd: projectRoot
  });

  if (result.status !== 0) {
    console.error('[ensure-api-build] Failed to build @aglit-ai/api');
    process.exit(result.status ?? 1);
  }
}

if (!existsSync(apiDistIndex)) {
  console.log('[ensure-api-build] dist/index.js not found for @aglit-ai/api.');
  buildApiPackage();
} else if (process.env.NODE_ENV === 'production' || process.env.AGLIT_FORCE_API_BUILD) {
  console.log('[ensure-api-build] Forcing @aglit-ai/api rebuild (NODE_ENV=production or AGLIT_FORCE_API_BUILD set)');
  buildApiPackage();
} else {
  console.log('[ensure-api-build] Found existing dist/index.js for @aglit-ai/api');
}
