#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(projectRoot, '..', '..');
process.env.NODE_ENV = 'development';
require('./dev-user-data').applyDevUserDataIsolation(process.env, { force: true });

const bootstrapMarkers = [
  path.join(projectRoot, 'dist-electron', 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'),
  path.join(projectRoot, 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
];
// The development watcher builds main into dist-dev-electron on startup.
// A production main.js is not a bootstrap prerequisite for source development.

const shouldForceBootstrap = String(process.env.AGLIT_DEV_BOOTSTRAP || '0') === '1';
const missingMarkers = bootstrapMarkers.filter(markerPath => !fs.existsSync(markerPath));

if (!shouldForceBootstrap && missingMarkers.length === 0) {
  // The standalone API can run without Electron, so its MCP bridge is not covered by the
  // Electron nodemon build. Rebuild this small source-dev artifact on every dev start rather
  // than letting provider configs keep pointing at an old runtime-emulation snapshot.
  const mcpBuild = spawnSync(
    process.execPath,
    [path.join(__dirname, 'build-mcp-stdio-server.js')],
    {
      cwd: projectRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        AGLIT_ELECTRON_DIST_DIR: process.env.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron',
      },
    }
  );
  if (mcpBuild.error) {
    throw mcpBuild.error;
  }
  if (mcpBuild.status !== 0) {
    process.exit(mcpBuild.status ?? 1);
  }
  console.log(
    '[predev] Refreshed the source-dev MCP bridge; skipping heavy desktop bootstrap. Set AGLIT_DEV_BOOTSTRAP=1 or run `pnpm run dev:bootstrap` after native/runtime changes.'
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

const packageManager = require('../../../scripts/deploy/native-package-manager.cjs')
  .nativePackageManager('pnpm');
const result = spawnSync(packageManager.executable, [...packageManager.args, 'run', 'dev:bootstrap'], {
  cwd: projectRoot,
  stdio: 'inherit',
  env: process.platform === 'darwin'
    ? { ...process.env, AGLIT_MAC_DESKTOP_DEPENDENCIES_ROOT: workspaceRoot }
    : process.env,
  windowsHide: true,
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
