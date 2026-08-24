#!/usr/bin/env node

/**
 * Work around electron-builder on Windows trying to execute pnpm.cjs directly
 * during install-app-deps. We force npm_execpath to pnpm.cmd so app-builder
 * spawns Node correctly. On macOS/Linux we leave env untouched.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const desktopPackage = require('../package.json');

function resolveElectronBuilderCli() {
  try {
    return require.resolve('electron-builder/cli.js', {
      paths: [path.join(__dirname, '..')],
    });
  } catch (error) {
    console.error('[install-app-deps] Failed to resolve electron-builder CLI:', error);
    process.exit(1);
  }
}

const env = { ...process.env };

if (env.AGLIT_SKIP_ELECTRON_BUILDER_INSTALL_APP_DEPS === '1') {
  console.log('[install-app-deps] Skipping electron-builder install-app-deps.');
  process.exit(0);
}

// electron-builder's standalone install-app-deps command does not honor the
// package-level npmRebuild=false setting before it starts scanning native
// dependencies. Electron 43 cannot compile legacy transitive NAN addons (for
// example Gemini CLI's optional node-pty 1.0), while our runtime dependencies
// ship compatible prebuilds and rebuild-native.js handles the one ABI-bound
// addon explicitly. Keep installs aligned with the packaging configuration.
if (desktopPackage.build?.npmRebuild === false) {
  console.log(
    '[install-app-deps] Skipping electron-builder install-app-deps because build.npmRebuild=false.'
  );
  process.exit(0);
}

function resolvePnpmCmd() {
  const candidates = [];
  if (env.PNPM_HOME) {
    candidates.push(path.join(env.PNPM_HOME, 'pnpm.cmd'));
  }
  if (env.APPDATA) {
    candidates.push(path.join(env.APPDATA, 'npm', 'pnpm.cmd'));
  }
  if (env.npm_execpath) {
    candidates.push(path.join(path.dirname(env.npm_execpath), 'pnpm.cmd'));
  }
  const pathEntries = (env.Path || env.PATH || '').split(';').filter(Boolean);
  for (const entry of pathEntries) {
    candidates.push(path.join(entry, 'pnpm.cmd'));
  }
  for (const candidate of candidates) {
    try {
      if (candidate && require('fs').existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore invalid paths.
    }
  }
  return 'pnpm.cmd';
}

if (process.platform === 'win32') {
  // pnpm sets npm_execpath to a .cjs file which isn't directly executable on Windows.
  env.npm_execpath = resolvePnpmCmd();
  env.npm_node_execpath = process.execPath;
}

const cliPath = resolveElectronBuilderCli();
const result = spawnSync(process.execPath, [cliPath, 'install-app-deps'], {
  stdio: 'inherit',
  env,
});

process.exit(result.status ?? 1);
