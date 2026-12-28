#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { buildIsolatedLocalHostShell } = require('./build-isolated-local-host-shell.cjs');
const { parseBootstrapConfiguration } = require('./isolated-host-package-bootstrap.cjs');
const { collectProviderRuntimeDependencyClosure } = require('./utils/provider-runtime-deps');
const packageDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(packageDir, '../..');

function isolatedRendererConfiguration(config, stage) {
  const approved = parseBootstrapConfiguration(config);
  return {
    root: packageDir,
    configFile: path.join(packageDir, 'vite.config.ts'),
    mode: 'development',
    base: '/',
    // Do not embed ambient VITE settings or a managed runtime endpoint.
    envPrefix: [],
    define: {
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api'),
      'import.meta.env.VITE_API_PORT': JSON.stringify(''),
      'import.meta.env.VITE_PUBLIC_API_BASE_URL': JSON.stringify(
        new URL('/api', approved.publicApiOrigin).href
      ),
      __AGLIT_SUBDOMAIN_PROXY_PORT__: JSON.stringify(''),
    },
    build: { outDir: path.join(stage, 'renderer'), emptyOutDir: true, sourcemap: false },
  };
}

function isolatedBuilderConfiguration(stage, output) {
  return {
    appId: 'ai.aglit.isolated-local-host-development',
    productName: 'Aglit Isolated Host Shell',
    directories: { app: stage, output },
    files: ['**/*'],
    asar: false,
    npmRebuild: false,
    electronDist: path.join(path.dirname(require.resolve('electron/package.json')), 'dist'),
    electronVersion: require('electron/package.json').version,
    mac: {
      target: ['zip'],
      identity: null,
      notarize: false,
      category: 'public.app-category.developer-tools',
    },
    forceCodeSigning: false,
    publish: null,
  };
}

function stageSqliteDependencies(stage) {
  const closure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: path.join(packageDir, 'node_modules'),
    entryPackages: ['better-sqlite3'],
    targetPlatform: 'darwin',
    targetArch: 'arm64',
  });
  if (closure.missing.length)
    throw new Error('Missing isolated storage dependencies: ' + closure.missing.join(','));
  for (const dependency of closure.resolved) {
    const target = path.join(stage, 'node_modules', dependency.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(dependency.packageDir, target, {
      recursive: true,
      dereference: true,
      filter: source =>
        !path.relative(dependency.packageDir, source).split(path.sep).includes('node_modules'),
    });
  }
  // Native ABI check uses Electron as Node, never launches/focuses any GUI.
  const check = spawnSync(
    require('electron'),
    ['-e', "const Database=require('better-sqlite3');const db=new Database(':memory:');db.close()"],
    {
      cwd: stage,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 15000,
    }
  );
  if (check.status !== 0)
    throw new Error(
      'Packaged Electron SQLite ABI check failed: ' +
        (check.stderr || check.error?.message || 'unknown')
    );
}

/** Build artifact metadata only. Never provisions an issuer, installs or starts a controller. */
function createIsolatedHostControllerStagingManifest(native, configuration, electronExecutable) {
  const config = parseBootstrapConfiguration(configuration);
  const root = native.rootDirectory;
  if (
    !native.portable ||
    !root ||
    !path.isAbsolute(root) ||
    native.entry !== path.join(root, 'native/local-host-shell-main.js') ||
    native.preload !== path.join(root, 'native/local-host-shell-preload.js') ||
    native.controllerEntry !== path.join(root, 'controller/local-host-controller.js')
  )
    throw new Error('Fixed portable controller layout required');
  const relativeFiles = [
    'controller/local-host-controller.js',
    'native/local-host-shell-main.js',
    'native/local-host-shell-preload.js',
    'native/sqlite-storage-worker.cjs',
    'native/sqlite-task-admission-fence.cjs',
    'native/sqlite-task-list-index.cjs',
    'native/sqlite-task-queue.cjs',
    'native/sqlite-pending-requests.cjs',
    'native/sqlite-task-capacity-reader.cjs',
    'native/sqlite-storage-diagnostics.cjs',
    'renderer/index.html',
    'node_modules/better-sqlite3/package.json',
  ];
  const artifacts = relativeFiles.map(relative => {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      fs.realpathSync(file) !== file ||
      stat.size > 256 * 1024 * 1024
    )
      throw new Error('Canonical controller artifact required: ' + relative);
    return {
      relativePath: relative,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    };
  });
  const { fingerprintApprovedHostBuild } = require(native.controllerEntry);
  if (typeof fingerprintApprovedHostBuild !== 'function')
    throw new Error('Compiled controller fingerprint export required');
  const executable = fs.realpathSync(electronExecutable);
  return {
    kind: 'nonproduction-isolated-host-controller-stage',
    rootDirectory: root,
    controllerEntry: 'controller/local-host-controller.js',
    nativeEntry: 'native/local-host-shell-main.js',
    preload: 'native/local-host-shell-preload.js',
    rendererEntry: 'renderer/index.html',
    electronExecutable: executable,
    buildSha256: fingerprintApprovedHostBuild(root, executable),
    configSha256: crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          googleLoginClientId: config.googleLoginClientId,
          publicApiOrigin: config.publicApiOrigin,
        })
      )
      .digest('hex'),
    artifacts,
    approved: false,
    installed: false,
    launched: false,
    physicalProof: false,
    requiresIssuerProvisioning: true,
    requiresShippedRendererReview: true,
    requiredChildArguments: ['--aglit-isolated-local-host-shell', '--aglit-host-controller-child'],
  };
}

async function packageIsolatedLocalHostShell(configuration) {
  // Validate fixed public development settings before creating build output.
  const config = parseBootstrapConfiguration(configuration);
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new Error('Mac arm64 packaging required');
  const base = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (base.status !== 0) throw new Error('Source revision unavailable');
  const native = await buildIsolatedLocalHostShell({ portable: true });
  const stage = native.rootDirectory;
  const output = fs.mkdtempSync(path.join(path.dirname(stage), 'isolated-host-download-'));
  try {
    fs.copyFileSync(
      path.join(__dirname, 'isolated-host-package-bootstrap.cjs'),
      path.join(stage, 'host-bootstrap.cjs')
    );
    fs.copyFileSync(
      path.join(__dirname, 'isolated-host-bootstrap.schema.json'),
      path.join(stage, 'isolated-host-bootstrap.schema.json')
    );
    fs.copyFileSync(
      path.join(__dirname, 'isolated-host-bootstrap-config.cjs'),
      path.join(stage, 'isolated-host-bootstrap-config.cjs')
    );
    fs.writeFileSync(path.join(stage, 'host-config.json'), JSON.stringify(config) + '\n');
    fs.writeFileSync(
      path.join(stage, 'package.json'),
      JSON.stringify({
        name: 'aglit-isolated-local-host-development',
        version: '0.0.1',
        description: 'Held nonproduction physical Mac setup shell',
        author: 'Aglit AI',
        main: 'host-bootstrap.cjs',
        dependencies: {
          'better-sqlite3': require(
            path.join(packageDir, 'node_modules/better-sqlite3/package.json')
          ).version,
        },
      }) + '\n'
    );
    stageSqliteDependencies(stage);
    // Build the actual shipped index.html/main.tsx/App graph into this owned output.
    const { build } = await import('vite');
    await build(isolatedRendererConfiguration(config, stage));
    const controllerStage = createIsolatedHostControllerStagingManifest(
      native,
      config,
      require('electron')
    );
    // Keep fingerprints outside the hashed root; no self-referential manifest or trust creation.
    fs.writeFileSync(
      path.join(output, 'isolated-host-controller-staging-manifest.json'),
      JSON.stringify(controllerStage, null, 2) + '\n'
    );
    const builder = require('electron-builder');
    const artifacts = await builder.build({
      targets: builder.Platform.MAC.createTarget(['zip'], builder.Arch.arm64),
      config: isolatedBuilderConfiguration(stage, output),
      publish: 'never',
    });
    const sourceCommit = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 5000,
    });
    if (sourceCommit.status !== 0) throw new Error('Source revision unavailable');
    if (sourceCommit.stdout.trim() !== base.stdout.trim())
      throw new Error('Source revision changed during package build');
    const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 5000,
    });
    const manifest = {
      kind: 'nonproduction-isolated-physical-host',
      sourceCommit: sourceCommit.stdout.trim(),
      sourceDirty: dirty.status !== 0 || Boolean(dirty.stdout.trim()),
      installed: false,
      launched: false,
      signed: false,
      physicalProof: false,
      receiverContract: 'POST /local-host-shell/target',
      controllerStage,
      artifacts: artifacts
        .filter(file => file.endsWith('.zip'))
        .map(file => ({
          file,
          sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
        })),
    };
    if (!manifest.artifacts.length) throw new Error('No isolated Mac download produced');
    fs.writeFileSync(
      path.join(output, 'isolated-host-package-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );
    return manifest;
  } catch (error) {
    // Retain diagnostic build output; never install, start, clean another build or publish.
    throw new Error('Isolated package failed at ' + stage + ': ' + error.message);
  }
}

module.exports = {
  isolatedBuilderConfiguration,
  isolatedRendererConfiguration,
  packageIsolatedLocalHostShell,
  stageSqliteDependencies,
  createIsolatedHostControllerStagingManifest,
};
if (require.main === module) {
  // Read only the approved development file. No production/shared credentials are copied.
  const development = require('dotenv').parse(
    fs.readFileSync(path.join(repoRoot, '.env.development'))
  );
  void packageIsolatedLocalHostShell({
    googleLoginClientId: development.GOOGLE_LOGIN_CLIENT_ID,
    publicApiOrigin: development.AGLIT_PUBLIC_API_URL,
  }).then(
    manifest => console.log(JSON.stringify(manifest, null, 2)),
    error => {
      console.error(error.message);
      process.exitCode = 1;
    }
  );
}
