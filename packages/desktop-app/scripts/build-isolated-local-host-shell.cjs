#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const packageDir = path.resolve(__dirname, '..');

/** Build only the held host entry. Never replace managed/release outputs or launch Electron. */
async function buildIsolatedLocalHostShell() {
  const cacheRoot = path.join(packageDir, '.cache');
  fs.mkdirSync(cacheRoot, { recursive: true });
  const outputDirectory = fs.mkdtempSync(path.join(cacheRoot, 'isolated-local-host-shell-'));
  try {
    const result = await esbuild.build({
      absWorkingDir: packageDir,
      entryPoints: {
        'local-host-shell-main': 'electron/local-host-shell-main.ts',
        'local-host-shell-preload': 'electron/local-host-shell-preload.ts',
      },
      outdir: outputDirectory,
      bundle: true,
      packages: 'external',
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
      'sqlite-task-list-index.cjs',
      'sqlite-task-discovery-index.cjs',
      'sqlite-storage-revisions.cjs',
      'sqlite-email-routing-index.cjs',
    ]) {
      fs.copyFileSync(
        path.join(packageDir, 'api/src/services/core', name),
        path.join(outputDirectory, name)
      );
    }
    const inputs = Object.keys(result.metafile.inputs);
    const forbidden = new Set([
      'electron/main.ts',
      'electron/runtime-supervisor.ts',
      'api/src/services/deploy/runtime-generation-supervisor.ts',
    ]);
    if (inputs.some(input => forbidden.has(input.replaceAll('\\', '/')))) {
      throw new Error('Managed runtime code is forbidden in the isolated host entry');
    }
    const manifest = {
      entry: path.join(outputDirectory, 'local-host-shell-main.js'),
      preload: path.join(outputDirectory, 'local-host-shell-preload.js'),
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
