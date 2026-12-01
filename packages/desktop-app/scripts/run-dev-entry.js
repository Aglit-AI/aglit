#!/usr/bin/env node
'use strict';

if (process.platform === 'darwin') {
  process.env.AGLIT_SKIP_LEAN_VM = '1';
  // Sign the Dev app with the stable local identity, not ad hoc: macOS binds
  // Screen Recording and Accessibility grants to an ad hoc cdhash, so every
  // re-sign silently revoked them. The VM engine signs itself ad hoc separately.
}

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(projectRoot, '..', '..');
const presets = {
  default: {
    AGLIT_DEV_WITH_PUBLIC_API: process.env.AGLIT_DEV_WITH_PUBLIC_API ?? (process.platform === 'darwin' ? '0' : '1'),
    AGLIT_DEV_WITH_MOBILE: '0',
  },
  all: { AGLIT_DEV_WITH_PUBLIC_API: '1' },
  lean: {
    AGLIT_DEV_WITH_PUBLIC_API: '0',
    AGLIT_DEV_WITH_MOBILE: '0',
    AGLIT_DEV_LEAN: '1',
  },
};
const args = process.argv.slice(2);
if (args.length) {
  const preset = args.length === 1 && args[0].startsWith('--preset=')
    ? args[0].slice('--preset='.length)
    : '';
  if (!Object.hasOwn(presets, preset)) {
    throw new Error('Use one development preset: default, all, or lean.');
  }
  Object.assign(process.env, presets[preset]);
}
process.env.AGLIT_DEV_BOOT_MOBILE_SIMULATOR = '0';
const lean = process.env.AGLIT_DEV_LEAN === '1';
const forceBootstrap = String(process.env.AGLIT_DEV_BOOTSTRAP || '0') === '1';
const electronExplicitlyDisabled = process.env.AGLIT_DEV_WITH_ELECTRON === '0';

delete process.env.AGLIT_DESKTOP_VM_DEV_SOURCE_ROOT;
delete process.env.AGLIT_DESKTOP_VM_DEV_EXECUTABLE;
delete process.env.AGLIT_LOCAL_DESKTOP_VM;
delete process.env.AGLIT_LOCAL_DESKTOP_VM_RESOURCES;
if (process.platform === 'darwin' && process.arch === 'arm64' && !electronExplicitlyDisabled &&
    process.env.AGLIT_DEV_VM_HARNESS !== '0') {
  try {
    process.env.AGLIT_LOCAL_DESKTOP_VM_RESOURCES = require('./build-local-mac-vm.cjs').buildLocalMacVm();
    process.env.AGLIT_LOCAL_DESKTOP_VM = '1';
    // The guest bootstrap must be the signed original; Dev reuses the one shipped
    // in the installed Desktop app unless a directory is supplied explicitly.
    if (!process.env.AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES) {
      const installed = '/Applications/Aglit.app/Contents/Resources';
      const names = ['customer-vendor-bootstrap.zip', 'customer-vendor-bootstrap-archive.json'];
      if (!names.every(name => fs.existsSync(path.join(installed, name)))) {
        throw new Error(`Local macOS VM setup needs the signed guest bootstrap. Install Aglit Desktop in /Applications or set AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES (missing in ${installed}).`);
      }
      process.env.AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES = installed;
    }
    console.log(`[dev] Signed guest bootstrap: ${process.env.AGLIT_DEV_MAC_BOOTSTRAP_RESOURCES}`);
    delete process.env.AGLIT_RUNTIME_ROOT;
    delete process.env.AGLIT_DESKTOP_DIST_DIR;
    delete process.env.AGLIT_DESKTOP_ENVIRONMENT;
    process.env.VITE_APP_HOST ||= require('../shared/desktop-environment.cjs').descriptor('dev').appOrigin;
    process.env.AGLIT_ELECTRON_DIST_DIR = path.join(projectRoot, 'dist-dev-electron');
    process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA = '0';
    process.env.AGLIT_DEV_CREATE_LOCAL_WINDOW ??= '1';
    console.log('[dev] Local macOS VM mode: ad-hoc engine; packaged VM admission is unchanged.');
  } catch (error) {
    console.error(`[dev] ${error.message}`);
    process.exit(1);
  }
}

const packageManager = require(path.join(repoRoot, 'scripts/deploy/native-package-manager.cjs'))
  .nativePackageManager('pnpm');

const run = (args, env = process.env) => {
  const result = spawnSync(packageManager.executable, [...packageManager.args, ...args], {
    cwd: projectRoot,
    stdio: 'inherit',
    windowsHide: true,
    env,
  });
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1);
  }
};

if (!lean && process.env.AGLIT_SKIP_LEAN_VM !== '1') {
  const leanVmPreflight = path.join(repoRoot, 'scripts', 'dev', 'run-lean-vm-preflight.js');
  const result = spawnSync(process.execPath, [leanVmPreflight], {
    cwd: repoRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
  });
  if (result.error) {
    console.warn(`[dev] Lean VM preflight could not start: ${result.error.message}`);
  }
  process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';
}

const electronInstallRelativePath = path.join(
  'node_modules',
  'electron',
  'dist',
  process.platform === 'darwin'
    ? 'Electron.app'
    : process.platform === 'win32'
      ? 'electron.exe'
      : 'electron'
);
const electronInstallMarkerCandidates = [
  path.join(projectRoot, electronInstallRelativePath),
  path.join(repoRoot, electronInstallRelativePath),
];
const hasElectronInstall = electronInstallMarkerCandidates.some(candidate =>
  fs.existsSync(candidate)
);

if (lean && (forceBootstrap || (!electronExplicitlyDisabled && !hasElectronInstall))) {
  console.error('[dev] Lean startup requires existing Electron/native artifacts; run the explicit bootstrap separately.');
  process.exit(1);
}

if (forceBootstrap || (!electronExplicitlyDisabled && !hasElectronInstall)) {
  console.log('[dev] Running native/electron bootstrap before desktop dev startup.');
  const bootstrapEnv = process.env.AGLIT_LOCAL_DESKTOP_VM === '1'
    ? { ...process.env, AGLIT_DESKTOP_ENVIRONMENT: 'dev' }
    : process.env;
  run(['run', 'rebuild'], bootstrapEnv);
  run(['run', 'install:electron'], bootstrapEnv);
} else if (electronExplicitlyDisabled) {
  console.log('[dev] Electron explicitly disabled; skipping native/electron bootstrap.');
} else {
  console.log(
    '[dev] Reusing existing native/electron artifacts. Set AGLIT_DEV_BOOTSTRAP=1 to force rebuild/install.'
  );
}

// Lean mode must not infer stale ownership or stop unrelated runtime services.
if (!lean) run(['exec', 'node', 'scripts/cleanup-stale-dev-servers.js']);
run(['exec', 'node', 'scripts/run-dev.js']);
