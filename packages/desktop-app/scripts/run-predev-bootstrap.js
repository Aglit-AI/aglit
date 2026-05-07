#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');

const bootstrapMarkers = [
  path.join(projectRoot, 'dist-electron', 'runtime', 'node'),
  path.join(projectRoot, 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
  path.join(projectRoot, 'dist-electron', 'desktop-app', 'electron', 'main.js'),
];

const shouldForceBootstrap = String(process.env.AGLIT_DEV_BOOTSTRAP || '0') === '1';
const missingMarkers = bootstrapMarkers.filter(markerPath => !fs.existsSync(markerPath));

if (!shouldForceBootstrap && missingMarkers.length === 0) {
  console.log(
    '[predev] Skipping heavy desktop bootstrap. Set AGLIT_DEV_BOOTSTRAP=1 or run `pnpm run dev:bootstrap` after native/runtime changes.'
  );
  process.exit(0);
}

if (missingMarkers.length > 0) {
  console.log('[predev] Missing required dev artifacts; running full desktop bootstrap.');
  for (const markerPath of missingMarkers) {
    console.log(`[predev] Missing: ${path.relative(projectRoot, markerPath)}`);
  }
} else {
  console.log('[predev] AGLIT_DEV_BOOTSTRAP=1 set; running full desktop bootstrap.');
}

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const result = spawnSync(command, ['run', 'dev:bootstrap'], {
  cwd: projectRoot,
  stdio: 'inherit',
  env: process.env,
});

process.exit(result.status ?? 1);
