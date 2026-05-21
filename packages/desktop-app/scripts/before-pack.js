#!/usr/bin/env node

/**
 * Electron builder beforePack hook
 * - Validates dist assets before packaging
 * - Fixes monorepo issues with missing LICENSE files
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync, spawnSync } = require('child_process');
const { validateDistAssets } = require('./validate-dist-assets');
const { validateMainFile } = require('./validate-electron-main-bundle');
const {
  collectProviderRuntimeDependencyClosure,
  isOptionalDependencyRelevantForTarget,
} = require('./utils/provider-runtime-deps');

const timerStarts = new Map();
const ts = () => new Date().toISOString();
const log = msg => console.log(`[${ts()}] ${msg}`);
const warn = msg => console.warn(`[${ts()}] ${msg}`);
const err = msg => console.error(`[${ts()}] ${msg}`);
const startTimer = label => {
  timerStarts.set(label, Date.now());
  log(`⏱️ START ${label}`);
};
const endTimer = label => {
  const start = timerStarts.get(label);
  const duration = start ? `${((Date.now() - start) / 1000).toFixed(1)}s` : 'unknown';
  log(`✅ END ${label} (${duration})`);
};

function pruneWindowsPythonStandalone(targetRoot) {
  if (process.platform !== 'win32') {
    return;
  }

  const removablePaths = [
    path.join(targetRoot, 'python', 'share', 'man'),
    path.join(targetRoot, 'python', 'share', 'doc'),
    path.join(targetRoot, 'python', 'lib', 'pkgconfig'),
  ];

  for (const candidate of removablePaths) {
    if (fs.existsSync(candidate)) {
      fs.rmSync(candidate, { recursive: true, force: true });
      log(`  🧹 Removed non-runtime Python path: ${candidate}`);
    }
  }

  const walk = currentPath => {
    const entries = fs.readdirSync(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);
      const stats = fs.lstatSync(entryPath);
      if (stats.isSymbolicLink()) {
        fs.rmSync(entryPath, { recursive: true, force: true });
        log(`  🧹 Removed Python symlink: ${entryPath}`);
        continue;
      }
      if (entry.isDirectory()) {
        walk(entryPath);
      }
    }
  };

  walk(path.join(targetRoot, 'python'));
}

function prunePythonVenvTemps(resourcesRoot) {
  const pythonVenvsRoot = path.join(resourcesRoot, 'python-venvs');
  if (!fs.existsSync(pythonVenvsRoot)) {
    return;
  }

  for (const platformEntry of fs.readdirSync(pythonVenvsRoot, { withFileTypes: true })) {
    if (!platformEntry.isDirectory()) {
      continue;
    }
    const tempDir = path.join(pythonVenvsRoot, platformEntry.name, '.temp');
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      log(`  🧹 Removed Python venv temp dir: ${tempDir}`);
    }
  }
}

module.exports = async function beforePack(context) {
  startTimer('beforePack');
  log('🔧 Running beforePack hook...');

  if (
    context.electronPlatformName === 'linux' &&
    process.platform !== 'linux' &&
    process.env.AGLIT_ALLOW_CROSS_PLATFORM_LINUX_PACKAGE !== '1'
  ) {
    err('\n❌ PACKAGING ABORTED: Linux desktop packages must be built on Linux.');
    err(
      `Host platform is ${process.platform}, but electron-builder target is linux. ` +
        'Cross-building from macOS/Windows can silently bundle host-native binaries ' +
        '(for example Sharp, cloudflared, better-sqlite3, and Node runtime).'
    );
    err(
      'Use a Linux build host/VM for release artifacts. Set ' +
        'AGLIT_ALLOW_CROSS_PLATFORM_LINUX_PACKAGE=1 only for local experiments that will not be shipped.'
    );
    process.exit(1);
  }

  // Ensure action tools are generated into dist/tools before packaging.
  // These are bundled into the app as extraResources and must exist for packaged custom tools.
  if (process.env.AGLIT_FAST_PACK === '1') {
    log('⚡ Fast pack mode - skipping sync action tools');
  } else {
    startTimer('sync action tools');
    try {
      const projectRoot = path.join(__dirname, '..', '..', '..');
      const syncScript = path.join(projectRoot, 'scripts', 'sync', 'sync-action-tools.ts');
      if (!fs.existsSync(syncScript)) {
        throw new Error(`sync-action-tools script missing at ${syncScript}`);
      }
      const maxAttempts = Number(process.env.AGLIT_SYNC_ACTION_TOOLS_RETRIES || '3');
      let lastError = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const result = spawnSync('node', ['--experimental-strip-types', syncScript], {
          cwd: projectRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (result.status === 0) {
          lastError = null;
          break;
        }

        const details =
          `sync-action-tools failed (attempt ${attempt}/${maxAttempts}, code=${result.status}).\n` +
          `${(result.stdout || '').trim()}\n` +
          `${(result.stderr || '').trim()}`;
        lastError = new Error(details);

        if (attempt < maxAttempts) {
          const delayMs = 5000 * attempt;
          warn(`⚠️  ${details}`);
          warn(`↻ Retrying sync-action-tools in ${Math.round(delayMs / 1000)}s...`);
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
      if (lastError) {
        throw lastError;
      }
      endTimer('sync action tools');
    } catch (error) {
      err('\n❌ PACKAGING ABORTED: Action tools sync failed');
      err(error.message || error);
      err('\nTo fix this, run:');
      err('  node --experimental-strip-types scripts/sync/sync-action-tools.ts\n');
      process.exit(1);
    }
  }

  // CRITICAL: Validate dist assets match index.html before packaging
  // This prevents shipping builds with mismatched/stale assets
  const distPath = path.join(__dirname, '..', 'dist');
  startTimer('validate dist assets');
  log('🔍 Validating dist assets before packaging...');
  try {
    validateDistAssets(distPath);
    endTimer('validate dist assets');
  } catch (error) {
    err('\n❌ PACKAGING ABORTED: Asset validation failed');
    err(error.message);
    err('\nTo fix this, run:');
    err('  pnpm run clean:dist && pnpm run build:ui\n');
    process.exit(1);
  }

  // Ensure the Electron main bundle isn't truncated before packaging
  const mainPath = path.join(
    __dirname,
    '..',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  );
  try {
    startTimer('validate main bundle');
    validateMainFile(mainPath);
    log('✅ Electron main bundle passed syntax validation');
    endTimer('validate main bundle');
  } catch (error) {
    err('\n❌ PACKAGING ABORTED: Electron main bundle is invalid');
    err(error.message);
    err('\nTo fix this, run:');
    err('  pnpm run build:electron\n');
    process.exit(1);
  }

  // Fix node-pty LICENSE missing in monorepo
  const projectRoot = path.join(__dirname, '..', '..', '..');
  const nodePtyLicense = path.join(projectRoot, 'node_modules', 'node-pty', 'LICENSE');
  const packageNodeModules = path.join(__dirname, '..', 'node_modules');
  const targetArch = normalizeElectronBuilderArch(context.arch) || process.arch;
  pruneNonTargetProviderVariants({
    packageNodeModules,
    targetPlatform: context.electronPlatformName,
    targetArch,
  });

  if (fs.existsSync(nodePtyLicense)) {
    // Ensure node_modules/node-pty exists in package directory
    const targetDir = path.join(packageNodeModules, 'node-pty');
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const targetLicense = path.join(targetDir, 'LICENSE');
    if (!fs.existsSync(targetLicense)) {
      log('📄 Copying node-pty LICENSE to fix monorepo issue...');
      fs.copyFileSync(nodePtyLicense, targetLicense);
      log('✅ LICENSE file copied');
    }

    const nodeGypBinDir = path.join(targetDir, 'build', 'node_gyp_bins');
    const pythonShimPath = path.join(nodeGypBinDir, 'python3');
    if (!fs.existsSync(pythonShimPath)) {
      fs.mkdirSync(nodeGypBinDir, { recursive: true });
      fs.writeFileSync(pythonShimPath, '#!/bin/sh\nexec /usr/bin/python3 "$@"\n', 'utf8');
      fs.chmodSync(pythonShimPath, 0o755);
      log('✅ Seeded node-pty node_gyp_bins/python3 shim');
    }
  }

  // Copy @aglit-ai packages to node_modules for MCP server
  startTimer('copy @aglit-ai packages');
  log('📦 Copying @aglit-ai packages to node_modules...');
  const aglitAiDir = path.join(packageNodeModules, '@aglit-ai');
  if (!fs.existsSync(aglitAiDir)) {
    fs.mkdirSync(aglitAiDir, { recursive: true });
  }

  const aglitAiPackages = ['types', 'crypto'];
  for (const pkg of aglitAiPackages) {
    const sourcePkg = path.join(projectRoot, 'packages', pkg);
    const targetPkg = path.join(aglitAiDir, pkg);

    if (fs.existsSync(sourcePkg)) {
      log(`  Copying @aglit-ai/${pkg}...`);

      // Copy the entire package directory
      copyRecursive(sourcePkg, targetPkg);

      log(`  ✅ Copied @aglit-ai/${pkg}`);
    } else {
      warn(`  ⚠️  @aglit-ai/${pkg} not found at ${sourcePkg}`);
    }
  }
  endTimer('copy @aglit-ai packages');

  // Copy @img packages (sharp native bindings) from root node_modules
  // pnpm hoists these to root, but electron-builder only packages local node_modules
  startTimer('copy @img packages');
  log('📦 Copying @img packages (sharp native bindings)...');
  const imgDir = path.join(packageNodeModules, '@img');
  if (!fs.existsSync(imgDir)) {
    fs.mkdirSync(imgDir, { recursive: true });
  }

  const rootImgDir = path.join(projectRoot, 'node_modules', '@img');
  if (fs.existsSync(rootImgDir)) {
    const imgPackages = fs.readdirSync(rootImgDir);
    for (const pkg of imgPackages) {
      const sourcePkg = path.join(rootImgDir, pkg);
      const targetPkg = path.join(imgDir, pkg);

      // Skip if already exists (not a symlink)
      if (fs.existsSync(targetPkg)) {
        const stats = fs.lstatSync(targetPkg);
        if (!stats.isSymbolicLink()) {
          log(`  ✅ @img/${pkg} already exists`);
          continue;
        }
        // Remove symlink, we need real files for packaging
        fs.unlinkSync(targetPkg);
      }

      log(`  Copying @img/${pkg}...`);
      copyRecursive(sourcePkg, targetPkg);
      log(`  ✅ Copied @img/${pkg}`);
    }
  } else {
    warn('  ⚠️  @img packages not found in root node_modules');
  }
  endTimer('copy @img packages');

  if (process.platform === 'win32') {
    syncTransformersSharpDlls({ packageNodeModules, projectRoot });
  }

  // Copy cloudflared package from root node_modules
  // pnpm hoists this to root, but electron-builder expects it in local node_modules
  startTimer('copy cloudflared');
  log('📦 Copying cloudflared package...');
  const cloudflaredSource = path.join(projectRoot, 'node_modules', 'cloudflared');
  const cloudflaredTarget = path.join(packageNodeModules, 'cloudflared');

  if (fs.existsSync(cloudflaredSource)) {
    // Skip if already exists (not a symlink)
    if (fs.existsSync(cloudflaredTarget)) {
      const stats = fs.lstatSync(cloudflaredTarget);
      if (!stats.isSymbolicLink()) {
        log('  ✅ cloudflared already exists');
      } else {
        // Remove symlink, we need real files for packaging
        fs.unlinkSync(cloudflaredTarget);
        copyRecursive(cloudflaredSource, cloudflaredTarget);
        log('  ✅ Copied cloudflared');
      }
    } else {
      copyRecursive(cloudflaredSource, cloudflaredTarget);
      log('  ✅ Copied cloudflared');
    }
  } else {
    warn('  ⚠️  cloudflared not found in root node_modules');
  }
  await ensureBundledCloudflaredBinary({
    cloudflaredTarget,
    targetPlatform: context.electronPlatformName,
    targetArch,
  });
  endTimer('copy cloudflared');

  // Ensure critical runtime packages are present in local node_modules.
  // In pnpm workspaces these can be missing locally after partial installs, which
  // leads to broken packaged apps (e.g. missing Gemini CLI / FFmpeg installer).
  startTimer('copy required runtime packages');
  log('📦 Ensuring required runtime packages are local...');
  const requiredRuntimePackages = [
    { name: 'sharp', required: true },
    { name: '@img/colour', required: true },
    { name: '@img/sharp-libvips-win32-x64', required: process.platform === 'win32' },
    { name: 'better-sqlite3', required: process.platform === 'win32' },
    { name: 'node-pty', required: process.platform === 'win32' },
    { name: 'ws', required: process.platform === 'win32' },
    { name: '@google/gemini-cli', required: true },
    { name: '@google/gemini-cli-core', required: true },
    { name: '@ffmpeg-installer', required: true },
    { name: '@xenova/transformers', required: true },
    { name: 'playwright', required: true },
    { name: 'playwright-core', required: true },
    { name: 'playwright-extra', required: true },
    { name: '@anthropic-ai/claude-code', required: true },
    { name: '@github/copilot', required: true },
    { name: '@openai/codex', required: true },
    { name: '@qwen-code/qwen-code', required: true },
  ];

  for (const pkg of requiredRuntimePackages) {
    ensureLocalPackageFromRoot({
      projectRoot,
      packageNodeModules,
      packageName: pkg.name,
      required: pkg.required,
    });
  }

  const rootNodeModules = path.join(projectRoot, 'node_modules');
  const providerClosure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: rootNodeModules,
  });
  if (providerClosure.missing.length > 0) {
    throw new Error(
      `Provider runtime dependency closure incomplete. Missing packages in root node_modules:\n` +
        `${providerClosure.missing.join('\n')}\n` +
        `Run pnpm install at repo root before packaging.`
    );
  }
  log(`  Resolving provider runtime closure (${providerClosure.packages.length} packages)...`);
  for (const packageName of providerClosure.packages) {
    ensureLocalPackageFromRoot({
      projectRoot,
      packageNodeModules,
      packageName,
      required: true,
    });
  }
  endTimer('copy required runtime packages');

  startTimer('validate critical bundled deps');
  validateCriticalBundledDeps({ packageNodeModules });
  ensureTransformersSharpVendor({ packageNodeModules, platform: context.electronPlatformName });
  endTimer('validate critical bundled deps');

  startTimer('validate kokoro mlx helper');
  try {
    validateKokoroMlxHelperArtifacts({ platform: context.electronPlatformName });
    endTimer('validate kokoro mlx helper');
  } catch (error) {
    err('\n❌ PACKAGING ABORTED: Kokoro MLX helper validation failed');
    err(error.message || error);
    process.exit(1);
  }

  const platform = context.electronPlatformName; // darwin, win32, linux
  const shouldBundleRuntimePython = (process.env.AGLIT_BUNDLE_RUNTIME_PYTHON || '').trim() !== '0';
  if (shouldBundleRuntimePython) {
    // Bundle Python virtual environments for the target platform
    startTimer('bundle python venvs');
    log('📦 Bundling Python virtual environments...');
    try {
      const { spawnSync } = require('child_process');
      const bundleScript = path.join(__dirname, 'bundle-python-venvs.js');
      const result = spawnSync('node', [bundleScript, '--platform', platform], {
        stdio: 'inherit',
        cwd: path.join(__dirname, '..'),
      });
      if (result.status !== 0) {
        warn('⚠️  Python venv bundling failed, continuing without bundled venvs');
      }
    } catch (error) {
      warn(`⚠️  Python venv bundling error: ${error.message}`);
    }
    endTimer('bundle python venvs');

    // Validate bundled venvs to avoid shipping broken Whisper/STT bundles
    startTimer('validate python venv bundles');
    try {
      validateBundledVenvs({ platform });
      endTimer('validate python venv bundles');
    } catch (error) {
      err('\n❌ PACKAGING ABORTED: Python venv validation failed');
      err(error.message || error);
      process.exit(1);
    }

    prunePythonVenvTemps(path.join(__dirname, '..', 'resources'));

    // Explicitly copy python-standalone to resources (electron-builder struggles with symlinks)
    startTimer('copy python standalone');
    log('📦 Copying Python standalone runtime...');
    const pythonStandaloneSrc = path.join(__dirname, '..', 'resources', 'python-standalone');
    const pythonStandaloneDest = path.join(
      __dirname,
      '..',
      'resources',
      'python-standalone-packaged'
    );
    if (fs.existsSync(pythonStandaloneSrc)) {
      // Copy with symlink preservation
      copyRecursiveWithSymlinks(pythonStandaloneSrc, pythonStandaloneDest);
      pruneWindowsPythonStandalone(pythonStandaloneDest);
      log('  ✅ Copied python-standalone for packaging');
    } else {
      warn('  ⚠️  python-standalone not found, venvs may not work in packaged app');
    }
    endTimer('copy python standalone');
  } else {
    log('⚡ Runtime Python bundling disabled (AGLIT_BUNDLE_RUNTIME_PYTHON=0)');
  }

  // Bundle Kokoro MLX models if available
  startTimer('bundle kokoro models');
  log('📦 Bundling Kokoro MLX models...');
  try {
    const { spawnSync } = require('child_process');
    const bundleScript = path.join(__dirname, 'bundle-kokoro-mlx-models.js');
    const result = spawnSync('node', [bundleScript], {
      stdio: 'inherit',
      cwd: path.join(__dirname, '..'),
    });
    if (result.status !== 0) {
      warn('⚠️  Kokoro MLX model bundling failed, continuing without bundled models');
    }
  } catch (error) {
    warn(`⚠️  Kokoro MLX model bundling error: ${error.message}`);
  }

  endTimer('bundle kokoro models');

  startTimer('validate kokoro mlx models');
  try {
    validateBundledKokoroMlxModels({ platform });
    endTimer('validate kokoro mlx models');
  } catch (error) {
    err('\n❌ PACKAGING ABORTED: Kokoro MLX model validation failed');
    err(error.message || error);
    process.exit(1);
  }

  // Bundle Kokoro ONNX voices into extraResources so packaged builds can run offline.
  // (The ONNX model itself is still downloaded on demand; voices are ~27MB and stable.)
  startTimer('bundle kokoro voices');
  try {
    const src = path.join(__dirname, '..', 'api', 'assets', 'kokoro', 'voices-v1.0.bin');
    const dest = path.join(__dirname, '..', 'resources', 'assets', 'kokoro', 'voices-v1.0.bin');
    if (!fs.existsSync(src)) {
      warn(`⚠️  Kokoro voices not found at ${src} (will require runtime download)`);
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      log('  ✅ Bundled Kokoro voices into resources/assets/kokoro/voices-v1.0.bin');
    }
  } catch (error) {
    warn(`⚠️  Failed to bundle Kokoro voices: ${error.message}`);
  }
  endTimer('bundle kokoro voices');

  log('✅ beforePack completed');
  endTimer('beforePack');
};

function syncTransformersSharpDlls({ packageNodeModules, projectRoot }) {
  const roots = [packageNodeModules, path.join(projectRoot, 'node_modules')];
  const platformDir = process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64';

  for (const root of roots) {
    const sharpDir = path.join(root, '@xenova', 'transformers', 'node_modules', 'sharp');
    const vendorDir = path.join(sharpDir, 'vendor');
    const releaseDir = path.join(sharpDir, 'build', 'Release');

    if (!fs.existsSync(vendorDir) || !fs.existsSync(releaseDir)) {
      continue;
    }

    const versions = fs
      .readdirSync(vendorDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory());
    let copied = 0;

    for (const version of versions) {
      const libDir = path.join(vendorDir, version.name, platformDir, 'lib');
      if (!fs.existsSync(libDir)) {
        continue;
      }

      const dlls = fs.readdirSync(libDir).filter(file => file.toLowerCase().endsWith('.dll'));
      for (const dll of dlls) {
        const src = path.join(libDir, dll);
        const dest = path.join(releaseDir, dll);
        if (!fs.existsSync(dest)) {
          fs.copyFileSync(src, dest);
          copied += 1;
        }
      }
    }

    if (copied > 0) {
      log(`  ✅ Copied ${copied} libvips DLLs for transformers sharp`);
    }

    return;
  }
}

function ensureLocalPackageFromRoot({ projectRoot, packageNodeModules, packageName, required }) {
  const segments = packageName.split('/');
  const sourcePath = path.join(projectRoot, 'node_modules', ...segments);
  const targetPath = path.join(packageNodeModules, ...segments);

  if (!fs.existsSync(sourcePath)) {
    if (required) {
      throw new Error(
        `Required package "${packageName}" missing at ${sourcePath}. ` +
          `Run pnpm install from repo root before packaging.`
      );
    }
    warn(`  Optional package ${packageName} not found at ${sourcePath}`);
    return;
  }

  if (fs.existsSync(targetPath)) {
    const stats = fs.lstatSync(targetPath);
    if (!stats.isSymbolicLink()) {
      const sourceIdentity = readPackageIdentity(sourcePath);
      const targetIdentity = readPackageIdentity(targetPath);
      const isUpToDate =
        sourceIdentity &&
        targetIdentity &&
        sourceIdentity.name === targetIdentity.name &&
        sourceIdentity.version === targetIdentity.version;

      if (isUpToDate) {
        log(`  ${packageName} already exists`);
        return;
      }

      fs.rmSync(targetPath, { recursive: true, force: true });
      if (sourceIdentity && targetIdentity) {
        log(
          `  Refreshing ${packageName} (${targetIdentity.version || 'unknown'} -> ${sourceIdentity.version || 'unknown'})`
        );
      } else {
        log(`  Refreshing ${packageName} (package metadata changed)`);
      }
    } else {
      fs.rmSync(targetPath, { recursive: true, force: true });
    }
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  // Resolve workspace symlinks to real files so packaged app does not depend on
  // host node_modules locations.
  fs.cpSync(sourcePath, targetPath, {
    recursive: true,
    dereference: true,
    force: true,
    errorOnExist: false,
  });
  log(`  Copied ${packageName}`);
}

function pruneNonTargetProviderVariants({ packageNodeModules, targetPlatform, targetArch }) {
  const candidatePackages = [
    '@anthropic-ai/claude-code-darwin-arm64',
    '@anthropic-ai/claude-code-darwin-x64',
    '@anthropic-ai/claude-code-linux-arm64',
    '@anthropic-ai/claude-code-linux-x64',
    '@anthropic-ai/claude-code-linux-arm64-musl',
    '@anthropic-ai/claude-code-linux-x64-musl',
    '@anthropic-ai/claude-code-win32-arm64',
    '@anthropic-ai/claude-code-win32-x64',
    '@github/copilot-darwin-arm64',
    '@github/copilot-darwin-x64',
    '@github/copilot-linux-arm64',
    '@github/copilot-linux-x64',
    '@github/copilot-win32-arm64',
    '@github/copilot-win32-x64',
    '@openai/codex-darwin-arm64',
    '@openai/codex-darwin-x64',
    '@openai/codex-linux-arm64',
    '@openai/codex-linux-x64',
    '@openai/codex-win32-arm64',
    '@openai/codex-win32-x64',
    '@lydell/node-pty-darwin-arm64',
    '@lydell/node-pty-darwin-x64',
    '@lydell/node-pty-linux-arm64',
    '@lydell/node-pty-linux-x64',
    '@lydell/node-pty-win32-arm64',
    '@lydell/node-pty-win32-x64',
    '@teddyzhu/clipboard-darwin-arm64',
    '@teddyzhu/clipboard-darwin-x64',
    '@teddyzhu/clipboard-linux-arm64-gnu',
    '@teddyzhu/clipboard-linux-x64-gnu',
    '@teddyzhu/clipboard-win32-arm64-msvc',
    '@teddyzhu/clipboard-win32-x64-msvc',
  ];

  for (const packageName of candidatePackages) {
    if (
      isOptionalDependencyRelevantForTarget(packageName, {
        targetPlatform,
        targetArch,
      })
    ) {
      continue;
    }

    const packagePath = path.join(packageNodeModules, ...packageName.split('/'));
    if (!fs.existsSync(packagePath)) {
      continue;
    }

    fs.rmSync(packagePath, { recursive: true, force: true });
    log(`  Pruned non-target runtime package ${packageName}`);
  }
}

function normalizeElectronBuilderArch(rawArch) {
  if (typeof rawArch === 'string') {
    return rawArch;
  }
  const archByCode = {
    0: 'ia32',
    1: 'x64',
    2: 'armv7l',
    3: 'arm64',
    4: 'universal',
  };
  return archByCode[rawArch] || '';
}

function readPackageIdentity(packageDir) {
  try {
    const packageJsonPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(packageJsonPath)) {
      return null;
    }
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    return {
      name: typeof packageJson.name === 'string' ? packageJson.name : null,
      version: typeof packageJson.version === 'string' ? packageJson.version : null,
    };
  } catch {
    return null;
  }
}

function resolveCloudflaredReleaseAsset({ targetPlatform, targetArch }) {
  if (targetPlatform === 'linux') {
    const linuxAssets = {
      arm64: 'cloudflared-linux-arm64',
      armv7l: 'cloudflared-linux-arm',
      arm: 'cloudflared-linux-arm',
      x64: 'cloudflared-linux-amd64',
      ia32: 'cloudflared-linux-386',
    };
    return linuxAssets[targetArch] || '';
  }
  return '';
}

function downloadFile(url, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });

  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        headers: {
          'user-agent': 'aglit-desktop-packager',
        },
      },
      response => {
        const redirectCodes = new Set([301, 302, 303, 307, 308]);
        if (redirectCodes.has(response.statusCode) && response.headers.location) {
          response.resume();
          downloadFile(response.headers.location, destination).then(resolve, reject);
          return;
        }

        if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
          response.resume();
          reject(new Error(`HTTP ${response.statusCode || 'unknown'} from ${url}`));
          return;
        }

        const file = fs.createWriteStream(destination);
        file.on('finish', () => file.close(resolve));
        file.on('error', error => {
          fs.unlink(destination, () => reject(error));
        });
        response.pipe(file);
      }
    );
    request.on('error', reject);
  });
}

function downloadCloudflaredBinary({ binaryPath, targetPlatform, targetArch, version }) {
  const releaseAsset = resolveCloudflaredReleaseAsset({ targetPlatform, targetArch });
  if (!releaseAsset) {
    throw new Error(
      `Unsupported cloudflared target for packaging: ${targetPlatform}/${targetArch}`
    );
  }

  const releaseBase =
    version === 'latest'
      ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/'
      : `https://github.com/cloudflare/cloudflared/releases/download/${version}/`;
  const url = `${releaseBase}${releaseAsset}`;
  log(`  📥 Installing cloudflared binary for ${targetPlatform}/${targetArch} (${version})...`);
  return downloadFile(url, binaryPath).then(() => {
    if (targetPlatform !== 'win32') {
      fs.chmodSync(binaryPath, 0o755);
    }
  });
}

function isExecutableCloudflaredBinary(binaryPath) {
  if (!fs.existsSync(binaryPath)) {
    return false;
  }
  const result = spawnSync(binaryPath, ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return result.status === 0;
}

function ensureBundledCloudflaredBinary({ cloudflaredTarget, targetPlatform, targetArch }) {
  if (!fs.existsSync(cloudflaredTarget)) {
    warn('  ⚠️  Skipping cloudflared binary install: package directory missing');
    return;
  }

  const binaryName = targetPlatform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const binaryPath = path.join(cloudflaredTarget, 'bin', binaryName);
  const targetMatchesHost = targetPlatform === process.platform && targetArch === process.arch;
  const shouldForceTargetBinary = targetPlatform === 'linux' && !targetMatchesHost;
  if (
    fs.existsSync(binaryPath) &&
    !shouldForceTargetBinary &&
    isExecutableCloudflaredBinary(binaryPath)
  ) {
    log(`  ✅ cloudflared binary already exists: ${binaryName}`);
    return;
  }
  if (fs.existsSync(binaryPath)) {
    warn(`  ⚠️  Replacing unusable or wrong-target cloudflared binary: ${binaryPath}`);
    fs.rmSync(binaryPath, { force: true });
  }

  const installerCliPath = path.join(cloudflaredTarget, 'lib', 'cloudflared.js');
  if (!fs.existsSync(installerCliPath)) {
    throw new Error(
      `cloudflared installer missing at ${installerCliPath}; cannot bundle cloudflared binary`
    );
  }

  const requestedVersion = (process.env.CLOUDFLARED_VERSION || '').trim() || '2025.8.1';
  if (shouldForceTargetBinary) {
    return downloadCloudflaredBinary({
      binaryPath,
      targetPlatform,
      targetArch,
      version: requestedVersion,
    }).then(() => {
      log(`  ✅ Installed cloudflared binary: ${binaryPath}`);
    });
  }

  log(`  📥 Installing cloudflared binary (${requestedVersion})...`);
  const result = spawnSync('node', [installerCliPath, 'bin', 'install', requestedVersion], {
    cwd: cloudflaredTarget,
    env: {
      ...process.env,
      // Force install path inside packaged node_modules so runtime resolution is deterministic.
      CLOUDFLARED_BIN: binaryPath,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.status !== 0 || !fs.existsSync(binaryPath)) {
    throw new Error(
      `Failed to install cloudflared binary for packaging.\n` +
        `stdout:\n${(result.stdout || '').trim()}\n` +
        `stderr:\n${(result.stderr || '').trim()}`
    );
  }

  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(binaryPath, 0o755);
    } catch (error) {
      warn(`  ⚠️  Unable to chmod cloudflared binary executable: ${error.message}`);
    }
  }

  log(`  ✅ Installed cloudflared binary: ${binaryPath}`);
}

function validateCriticalBundledDeps({ packageNodeModules }) {
  const packageRoot = path.join(__dirname, '..');
  const geminiCliEntrypoints = [
    path.join(packageNodeModules, '@google', 'gemini-cli', 'dist', 'index.js'),
    path.join(packageNodeModules, '@google', 'gemini-cli', 'bundle', 'gemini.js'),
  ];

  const requiredPaths = [
    path.join(packageNodeModules, 'sharp', 'package.json'),
    path.join(packageNodeModules, '@img', 'colour', 'package.json'),
    path.join(packageNodeModules, '@google', 'gemini-cli-core', 'package.json'),
    path.join(packageNodeModules, '@ffmpeg-installer', 'ffmpeg', 'package.json'),
    path.join(packageRoot, 'dist-electron', 'desktop-app', 'scripts', 'install-ffmpeg.js'),
    path.join(
      packageRoot,
      'dist-electron',
      'desktop-app',
      'scripts',
      'vendor',
      '@ffmpeg-installer',
      'ffmpeg',
      'package.json'
    ),
  ];

  const missing = requiredPaths.filter(candidate => !fs.existsSync(candidate));
  if (!geminiCliEntrypoints.some(candidate => fs.existsSync(candidate))) {
    missing.unshift(
      `${path.join(packageNodeModules, '@google', 'gemini-cli')} (expected dist/index.js or bundle/gemini.js)`
    );
  }
  if (missing.length > 0) {
    throw new Error(
      `Critical bundled dependencies are missing:\n${missing.join('\n')}\n` +
        'Run pnpm install and pnpm run prepare:runtime before packaging.'
    );
  }

  const linuxCodexPlatformBinaryByArch = {
    arm64: path.join(
      packageNodeModules,
      '@openai',
      'codex-linux-arm64',
      'vendor',
      'aarch64-unknown-linux-musl',
      'codex',
      'codex'
    ),
    x64: path.join(
      packageNodeModules,
      '@openai',
      'codex-linux-x64',
      'vendor',
      'x86_64-unknown-linux-musl',
      'codex',
      'codex'
    ),
  };
  const codexPlatformBinaryByHost = {
    win32: path.join(
      packageNodeModules,
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
      'codex',
      'codex.exe'
    ),
    darwin: path.join(
      packageNodeModules,
      '@openai',
      'codex-darwin-arm64',
      'vendor',
      'aarch64-apple-darwin',
      'codex',
      'codex'
    ),
    linux: linuxCodexPlatformBinaryByArch[process.arch],
  };

  const hostCodexBinary = codexPlatformBinaryByHost[process.platform];
  if (hostCodexBinary && !fs.existsSync(hostCodexBinary)) {
    throw new Error(
      `Critical bundled dependency missing: Codex platform binary not found at ${hostCodexBinary}\n` +
        'Ensure @openai/codex optional platform package is installed before packaging.'
    );
  }

  const sharpHostRuntimeByPlatformArch = {
    darwin: {
      arm64: {
        nodeBinary: path.join(
          packageNodeModules,
          '@img',
          'sharp-darwin-arm64',
          'lib',
          'sharp-darwin-arm64.node'
        ),
        libDir: path.join(packageNodeModules, '@img', 'sharp-libvips-darwin-arm64', 'lib'),
        libPattern: /\.dylib$/i,
      },
      x64: {
        nodeBinary: path.join(
          packageNodeModules,
          '@img',
          'sharp-darwin-x64',
          'lib',
          'sharp-darwin-x64.node'
        ),
        libDir: path.join(packageNodeModules, '@img', 'sharp-libvips-darwin-x64', 'lib'),
        libPattern: /\.dylib$/i,
      },
    },
    linux: {
      arm64: {
        nodeBinary: path.join(
          packageNodeModules,
          '@img',
          'sharp-linux-arm64',
          'lib',
          'sharp-linux-arm64.node'
        ),
        libDir: path.join(packageNodeModules, '@img', 'sharp-libvips-linux-arm64', 'lib'),
        libPattern: /\.so(\.|$)/i,
      },
      x64: {
        nodeBinary: path.join(
          packageNodeModules,
          '@img',
          'sharp-linux-x64',
          'lib',
          'sharp-linux-x64.node'
        ),
        libDir: path.join(packageNodeModules, '@img', 'sharp-libvips-linux-x64', 'lib'),
        libPattern: /\.so(\.|$)/i,
      },
    },
    win32: {
      arm64: {
        nodeBinary: path.join(
          packageNodeModules,
          '@img',
          'sharp-win32-arm64',
          'lib',
          'sharp-win32-arm64.node'
        ),
        libDir: path.join(packageNodeModules, '@img', 'sharp-libvips-win32-arm64', 'lib'),
        libPattern: /\.dll$/i,
      },
      x64: {
        nodeBinary: path.join(
          packageNodeModules,
          '@img',
          'sharp-win32-x64',
          'lib',
          'sharp-win32-x64.node'
        ),
        libDir: path.join(packageNodeModules, '@img', 'sharp-libvips-win32-x64', 'lib'),
        libPattern: /\.dll$/i,
      },
    },
  };

  const hostSharpRuntime = sharpHostRuntimeByPlatformArch[process.platform]?.[process.arch] || null;
  const missingSharpRuntimePaths = [];
  if (hostSharpRuntime) {
    if (!fs.existsSync(hostSharpRuntime.nodeBinary)) {
      missingSharpRuntimePaths.push(hostSharpRuntime.nodeBinary);
    }

    const libDirEntries = fs.existsSync(hostSharpRuntime.libDir)
      ? fs.readdirSync(hostSharpRuntime.libDir)
      : [];
    const hasMatchingRuntimeLib = libDirEntries.some(entry =>
      hostSharpRuntime.libPattern.test(entry)
    );
    if (!hasMatchingRuntimeLib) {
      missingSharpRuntimePaths.push(`${hostSharpRuntime.libDir} (${hostSharpRuntime.libPattern})`);
    }
  }
  if (missingSharpRuntimePaths.length > 0) {
    throw new Error(
      `Critical bundled Sharp runtime files are missing:\n${missingSharpRuntimePaths.join('\n')}\n` +
        'Ensure sharp and its platform packages are installed and copied before packaging.'
    );
  }
}

function ensureTransformersSharpVendor({ packageNodeModules, platform }) {
  // @xenova/transformers unconditionally imports `sharp` in its image utilities.
  // If sharp@0.32.x install scripts are blocked, libvips isn't downloaded and
  // packaged apps log failures like "libvips-cpp.42.dylib not found".
  //
  // Fix at packaging time by downloading the vendor libs when missing.
  // electron-builder must unpack this vendor directory (see build.asarUnpack).
  if (platform !== 'darwin') return;

  const sharpRoot = path.join(
    packageNodeModules,
    '@xenova',
    'transformers',
    'node_modules',
    'sharp'
  );
  const libvipsScript = path.join(sharpRoot, 'install', 'libvips.js');
  const vendorDir = path.join(sharpRoot, 'vendor');

  if (!fs.existsSync(libvipsScript)) {
    return;
  }

  if (fs.existsSync(vendorDir)) {
    const findResult = spawnSync('find', [vendorDir, '-name', '*.dylib', '-print', '-quit'], {
      encoding: 'utf8',
    });
    if (findResult.status === 0 && String(findResult.stdout || '').trim()) {
      return;
    }
  }

  log('📦 Ensuring @xenova/transformers sharp vendor (libvips) is present...');
  const result = spawnSync('node', [libvipsScript], {
    stdio: 'inherit',
    cwd: sharpRoot,
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(
      `Failed to prepare sharp vendor libs for @xenova/transformers.\n` +
        `Expected vendor libs under: ${vendorDir}\n` +
        `Try running: node ${libvipsScript}`
    );
  }
}

function validateBundledVenvs({ platform }) {
  const venvRoot = path.join(__dirname, '..', 'resources', 'python-venvs', platform);
  const manifestPath = path.join(venvRoot, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Bundled venv manifest missing at ${manifestPath}`);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Bundled venv manifest invalid: ${error.message}`);
  }

  const bundles = Array.isArray(manifest.bundles) ? manifest.bundles : [];
  const bundleMap = new Map(bundles.map(bundle => [bundle.name, bundle]));
  const requiredVenvs = ['whisper'];
  // Default behavior on Windows: keep the installer/bundle smaller and faster to produce by
  // downloading heavy Python venv archives at runtime (first run) if they aren't bundled.
  // CI/release pipelines can force strict bundling by setting AGLIT_REQUIRE_BUNDLED_VENVS=1.
  const requireBundledVenvs = process.env.AGLIT_REQUIRE_BUNDLED_VENVS === '1';
  const allowRuntimeDownload =
    process.env.AGLIT_ALLOW_RUNTIME_VENV_DOWNLOAD === '1' ||
    (!requireBundledVenvs && platform === 'win32');

  for (const name of requiredVenvs) {
    const entry = bundleMap.get(name);
    if (!entry || !entry.archive) {
      throw new Error(`Required venv "${name}" missing from manifest`);
    }
    const archivePath = path.join(venvRoot, entry.archive);
    if (!fs.existsSync(archivePath)) {
      if (allowRuntimeDownload && entry.asset && String(entry.asset).trim()) {
        warn(
          `⚠️  Required venv archive not bundled (${archivePath}). ` +
            `Will be downloaded at runtime as asset "${entry.asset}".`
        );
        continue;
      }
      throw new Error(
        `Required venv archive missing: ${archivePath}\n` +
          `Run: node scripts/bundle-python-venvs.js --platform ${platform}\n` +
          `Or allow runtime download by setting AGLIT_ALLOW_RUNTIME_VENV_DOWNLOAD=1 (default on win32).`
      );
    }
    if (platform === 'darwin' && name === 'whisper') {
      validateWhisperArchive(archivePath);
    }
  }
}

function validateWhisperArchive(archivePath) {
  const result = spawnSync('tar', ['-tzf', archivePath], { encoding: 'utf8' });
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    throw new Error(
      `Unable to inspect whisper archive (${archivePath}): ${stderr || 'tar failed'}`
    );
  }

  const entries = (result.stdout || '').split('\n');
  const hasPython = entries.some(entry => entry.startsWith('whisper/bin/python'));
  const hasMlx = entries.some(entry =>
    /\/site-packages\/mlx_whisper\/__init__\.py$/i.test(entry.trim())
  );

  if (!hasPython) {
    throw new Error(`Whisper archive missing python binary: ${archivePath}`);
  }
  if (!hasMlx) {
    throw new Error(
      `Whisper archive missing mlx_whisper package. Rebuild the whisper venv before packaging.`
    );
  }
}

function validateKokoroMlxHelperArtifacts({ platform }) {
  if (platform !== 'darwin') return;

  const packageRoot = path.join(__dirname, '..');
  const helperPath = path.join(
    packageRoot,
    'dist-electron',
    'desktop-app',
    'bin',
    'kokoro-tts-helper'
  );
  const metallibPath = path.join(
    packageRoot,
    'dist-electron',
    'desktop-app',
    'bin',
    'mlx-swift_Cmlx.bundle',
    'Contents',
    'Resources',
    'default.metallib'
  );

  const missing = [];
  if (!fs.existsSync(helperPath)) missing.push(helperPath);
  if (!fs.existsSync(metallibPath)) missing.push(metallibPath);

  // SwiftPM resource bundles required by the helper at runtime (Bundle.module).
  // If these are missing, the helper may work on the build machine (due to an absolute
  // fallback path baked into the binary) but will crash on customer machines.
  const requiredBundles = [
    'KokoroSwift_KokoroSwift.bundle',
    'MisakiSwift_MisakiSwift.bundle',
    'ZIPFoundation_ZIPFoundation.bundle',
  ];
  for (const bundleName of requiredBundles) {
    const bundlePath = path.join(packageRoot, 'dist-electron', 'desktop-app', 'bin', bundleName);
    if (!fs.existsSync(bundlePath)) missing.push(bundlePath);
  }

  // Some builds link Kokoro/Misaki statically (no dylibs). Only require the dylibs when the
  // helper actually depends on them via @rpath.
  const deps = (() => {
    try {
      const { spawnSync } = require('child_process');
      const result = spawnSync('otool', ['-L', helperPath], { encoding: 'utf8' });
      const output = `${result.stdout || ''}\n${result.stderr || ''}`;
      return {
        raw: output,
        needsKokoroSwift: /@rpath\/libKokoroSwift\.dylib/i.test(output),
        needsMisakiSwift: /@rpath\/libMisakiSwift\.dylib/i.test(output),
      };
    } catch {
      return { raw: '', needsKokoroSwift: false, needsMisakiSwift: false };
    }
  })();

  if (deps.needsKokoroSwift) {
    const kokoroSwiftLibPath = path.join(
      packageRoot,
      'dist-electron',
      'desktop-app',
      'bin',
      'libKokoroSwift.dylib'
    );
    if (!fs.existsSync(kokoroSwiftLibPath)) missing.push(kokoroSwiftLibPath);
  }
  if (deps.needsMisakiSwift) {
    const misakiSwiftLibPath = path.join(
      packageRoot,
      'dist-electron',
      'desktop-app',
      'bin',
      'libMisakiSwift.dylib'
    );
    if (!fs.existsSync(misakiSwiftLibPath)) missing.push(misakiSwiftLibPath);
  }

  if (missing.length > 0) {
    throw new Error(
      `Kokoro MLX helper artifacts missing:\n${missing.join('\n')}\n` +
        'Run: pnpm --filter @aglit-ai/desktop-app run build:kokoro-tts-helper\n' +
        'If you really need to bypass this locally, set AGLIT_ALLOW_MISSING_KOKORO_METALLIB=1.'
    );
  }
}

function validateBundledKokoroMlxModels({ platform }) {
  if (platform !== 'darwin') return;
  if (process.env.AGLIT_ALLOW_RUNTIME_KOKORO_MLX_DOWNLOAD === '1') {
    return;
  }

  const packageRoot = path.join(__dirname, '..');
  const modelDir = path.join(packageRoot, 'resources', 'kokoro-mlx', 'models');
  const modelPath = path.join(modelDir, 'kokoro-v1_0.safetensors');
  const voicesPath = path.join(modelDir, 'voices.npz');

  const missing = [];
  if (!fs.existsSync(modelPath)) missing.push(modelPath);
  if (!fs.existsSync(voicesPath)) missing.push(voicesPath);

  const isLikelyGitLfsPointer = filePath => {
    try {
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(64);
        const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
        const head = buf.slice(0, bytes).toString('utf8');
        return head.startsWith('version https://git-lfs.github.com/spec/v1');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  };

  const MIN_MODEL_BYTES = 50 * 1024 * 1024;
  const MIN_VOICES_BYTES = 1 * 1024 * 1024;
  const isTooSmall = (filePath, minBytes) => {
    try {
      return fs.statSync(filePath).size < minBytes;
    } catch {
      return true;
    }
  };

  if (missing.length === 0) {
    if (isLikelyGitLfsPointer(modelPath) || isTooSmall(modelPath, MIN_MODEL_BYTES)) {
      throw new Error(
        `Kokoro MLX model file is missing or invalid (likely LFS pointer): ${modelPath}\n` +
          `Ensure Git LFS assets are fetched, or set AGLIT_ALLOW_RUNTIME_KOKORO_MLX_DOWNLOAD=1 to allow runtime download.`
      );
    }
    if (isLikelyGitLfsPointer(voicesPath) || isTooSmall(voicesPath, MIN_VOICES_BYTES)) {
      throw new Error(
        `Kokoro MLX voices file is missing or invalid (likely LFS pointer): ${voicesPath}\n` +
          `Ensure Git LFS assets are fetched, or set AGLIT_ALLOW_RUNTIME_KOKORO_MLX_DOWNLOAD=1 to allow runtime download.`
      );
    }
    return;
  }

  throw new Error(
    `Kokoro MLX model files missing:\n${missing.join('\n')}\n` +
      `Ensure Git LFS assets are fetched (kokoro-v1_0.safetensors, voices.npz).\n` +
      `Or set AGLIT_ALLOW_RUNTIME_KOKORO_MLX_DOWNLOAD=1 to allow runtime download (not recommended for releases).`
  );
}

// Helper function to copy directories recursively with symlink support
function copyRecursiveWithSymlinks(src, dest) {
  // Remove existing destination to ensure clean copy
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { recursive: true, force: true });
  }

  if (process.platform === 'win32') {
    fs.mkdirSync(dest, { recursive: true });
    const args = [
      src,
      dest,
      '/E',
      '/R:2',
      '/W:1',
      '/NFL',
      '/NDL',
      '/NJH',
      '/NJS',
      '/NP',
      '/XD',
      '__pycache__',
      '/XF',
      '*.pyc',
      '*.pyo',
    ];
    const result = spawnSync('robocopy', args, { stdio: 'pipe' });
    const status = typeof result.status === 'number' ? result.status : 0;
    if (status > 7) {
      throw new Error(
        `robocopy failed copying ${src} -> ${dest} (exit ${status})${
          result.stderr ? `: ${result.stderr.toString()}` : ''
        }`
      );
    }
    return;
  }

  fs.mkdirSync(dest, { recursive: true });

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    // Drop Python bytecode caches from packaged standalone runtime.
    // They are not required for execution and dramatically increase signing work.
    if (entry.name === '__pycache__') {
      continue;
    }
    if (!entry.isDirectory() && (entry.name.endsWith('.pyc') || entry.name.endsWith('.pyo'))) {
      continue;
    }

    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isSymbolicLink()) {
      if (process.platform === 'win32') {
        const realPath = fs.realpathSync(srcPath);
        const realStat = fs.statSync(realPath);
        if (realStat.isDirectory()) {
          copyRecursiveWithSymlinks(realPath, destPath);
        } else {
          fs.copyFileSync(realPath, destPath);
        }
      } else {
        const linkTarget = fs.readlinkSync(srcPath);
        fs.symlinkSync(linkTarget, destPath);
      }
    } else if (entry.isDirectory()) {
      copyRecursiveWithSymlinks(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Helper function to copy directories recursively
function copyRecursive(src, dest) {
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
  }

  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    // Skip node_modules and other unwanted directories
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }

    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}
