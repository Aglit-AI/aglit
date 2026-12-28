#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const packageDir = path.resolve(__dirname, '..');

/** Build only the held host entry. Never replace managed/release outputs or launch Electron. */
async function buildIsolatedLocalHostShell({ portable = false } = {}) {
  const cacheRoot = path.join(packageDir, '.cache');
  fs.mkdirSync(cacheRoot, { recursive: true });
  const outputDirectory = fs.mkdtempSync(path.join(cacheRoot, 'isolated-local-host-shell-'));
  const nativeDirectory = path.join(outputDirectory, 'native');
  fs.mkdirSync(nativeDirectory, { recursive: true });
  fs.chmodSync(outputDirectory, 0o700);
  try {
    const result = await esbuild.build({
      absWorkingDir: packageDir,
      entryPoints: {
        'native/local-host-shell-main': 'electron/local-host-shell-main.ts',
        'native/local-host-shell-preload': 'electron/local-host-shell-preload.ts',
        'controller/local-host-controller':
          'api/src/standalone/local-host-controller-installation.ts',
      },
      outdir: outputDirectory,
      bundle: true,
      ...(portable
        ? {
            external: ['electron', 'better-sqlite3'],
            // The held shell uses only SDK config resolution; avoid barrel schema/transport setup.
            alias: { '@aglit-ai/sdk': path.resolve(packageDir, '../sdk/src/ipc-client.ts') },
          }
        : { packages: 'external' }),
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      tsconfig: path.join(packageDir, 'tsconfig.electron.json'),
      metafile: true,
      write: true,
      logLevel: 'warning',
    });
    // Bundled FileStorageManager resolves its SQLite worker beside the native entry.
    // Copy code assets only; do not read any installed user profile or identity material.
    for (const name of [
      'sqlite-storage-worker.cjs',
      'sqlite-task-admission-fence.cjs',
      'sqlite-task-list-index.cjs',
      'sqlite-task-queue.cjs',
      'sqlite-pending-requests.cjs',
      'sqlite-task-discovery-index.cjs',
      'sqlite-storage-revisions.cjs',
      'sqlite-session-lifecycle.cjs',
      'sqlite-chat-stars.cjs',
      'sqlite-email-routing-index.cjs',
      'sqlite-task-capacity-reader.cjs',
      'sqlite-storage-request-scope.cjs',
      'sqlite-storage-diagnostics.cjs',
    ]) {
      fs.copyFileSync(
        path.join(packageDir, 'api/src/services/core', name),
        path.join(nativeDirectory, name)
      );
    }
    const inputs = Object.keys(result.metafile.inputs);
    const forbidden = new Set([
      'electron/main.ts',
      'electron/runtime-supervisor.ts',
      'api/src/services/deploy/runtime-generation-supervisor.ts',
      'api/src/routers/remote-access-public-auth.ts',
    ]);
    if (inputs.some(input => forbidden.has(input.replaceAll('\\', '/')))) {
      throw new Error('Managed runtime code is forbidden in the isolated host entry');
    }
    const manifest = {
      rootDirectory: outputDirectory,
      entry: path.join(nativeDirectory, 'local-host-shell-main.js'),
      preload: path.join(nativeDirectory, 'local-host-shell-preload.js'),
      controllerEntry: path.join(outputDirectory, 'controller/local-host-controller.js'),
      portable,
      requiredArgument: '--aglit-isolated-local-host-shell',
      startsRuntime: false,
      launchesApplication: false,
      requiresAuditedPhysicalHostLaunch: true,
      sourceInputs: inputs,
    };
    fs.writeFileSync(
      path.join(outputDirectory, 'build-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );
    return manifest;
  } catch (error) {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { buildIsolatedLocalHostShell };
if (require.main === module) {
  buildIsolatedLocalHostShell().then(
    manifest => console.log(JSON.stringify(manifest, null, 2)),
    error => {
      console.error(error);
      process.exitCode = 1;
    }
  );
}
