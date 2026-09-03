#!/usr/bin/env node

/**
 * Fix node-pty Debug symlink for development mode
 *
 * node-pty in development mode looks for build/Debug/pty.node
 * but electron-rebuild only creates build/Release/pty.node
 *
 * This script creates a Debug -> Release symlink so development mode works.
 */

const fs = require('fs');
const path = require('path');

const NODE_PTY_ASAR_REWRITES = [
  {
    unsafe: "helperPath.replace('app.asar', 'app.asar.unpacked')",
    safe: "helperPath.replace(/([/\\\\])app\\.asar([/\\\\])/, '$1app.asar.unpacked$2')",
  },
  {
    unsafe: "helperPath.replace('node_modules.asar', 'node_modules.asar.unpacked')",
    safe: "helperPath.replace(/([/\\\\])node_modules\\.asar([/\\\\])/, '$1node_modules.asar.unpacked$2')",
  },
];

function patchNodePtyAsarPathRewrites(source) {
  return NODE_PTY_ASAR_REWRITES.reduce(
    (patchedSource, { unsafe, safe }) => patchedSource.split(unsafe).join(safe),
    source
  );
}

function patchNodePtyRuntimeSources(nodePtyPackagePath) {
  const runtimeSources = ['lib/unixTerminal.js', 'src/unixTerminal.ts'];
  for (const relativePath of runtimeSources) {
    const sourcePath = path.join(nodePtyPackagePath, relativePath);
    if (!fs.existsSync(sourcePath)) {
      continue;
    }
    const source = fs.readFileSync(sourcePath, 'utf8');
    const patchedSource = patchNodePtyAsarPathRewrites(source);
    if (patchedSource !== source) {
      fs.writeFileSync(sourcePath, patchedSource);
      console.log(`✅ [fix-node-pty] Patched packaged helper path in ${relativePath}`);
    }
  }
}

function stagePatchedNodePtyRuntimeSources(sourcePackagePath, targetPackagePath) {
  fs.rmSync(targetPackagePath, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetPackagePath), { recursive: true });
  // Preserve relative links exactly. Node's default cp behavior rewrites a relative symlink to
  // its absolute source path, which leaves an app bundle pointing back into the build checkout
  // and makes macOS codesign reject the staged bundle.
  fs.cpSync(sourcePackagePath, targetPackagePath, {
    recursive: true,
    verbatimSymlinks: true,
  });
  patchNodePtyRuntimeSources(targetPackagePath);

  const requiredRelativePaths = [
    'package.json',
    'lib/index.js',
    'lib/unixTerminal.js',
    path.join('prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    path.join('prebuilds', `${process.platform}-${process.arch}`, 'pty.node'),
  ];
  const stagedPaths = requiredRelativePaths.map(relativePath =>
    path.join(targetPackagePath, relativePath)
  );
  for (const stagedPath of stagedPaths) {
    if (!fs.existsSync(stagedPath)) {
      throw new Error(`Staged node-pty package is incomplete: ${stagedPath}`);
    }
  }
  for (const relativePath of ['lib/unixTerminal.js', 'src/unixTerminal.ts']) {
    const stagedPath = path.join(targetPackagePath, relativePath);
    if (!fs.existsSync(stagedPath)) {
      continue;
    }
    const stagedSource = fs.readFileSync(stagedPath, 'utf8');
    const unsafeRewrite = NODE_PTY_ASAR_REWRITES.find(({ unsafe }) =>
      stagedSource.includes(unsafe)
    );
    if (unsafeRewrite) {
      throw new Error(`Unsafe node-pty asar rewrite remains in ${stagedPath}`);
    }
  }
  return stagedPaths;
}

function resolveNodePtyPackagePath() {
  const searchPaths = [
    path.join(__dirname, '..'), // packages/desktop-app
    path.join(__dirname, '../../../'), // monorepo root (legacy location)
  ];

  try {
    const pkgPath = require.resolve('node-pty/package.json', { paths: searchPaths });
    return path.dirname(pkgPath);
  } catch (error) {
    // Fallback to manual locations in case require.resolve fails.
    for (const basePath of searchPaths) {
      const manualPkgPath = path.join(basePath, 'node_modules', 'node-pty', 'package.json');
      if (fs.existsSync(manualPkgPath)) {
        return path.dirname(manualPkgPath);
      }
    }
  }

  return null;
}

function ensureExecutable(filePath, label) {
  if (!fs.existsSync(filePath)) {
    return false;
  }
  try {
    const stats = fs.statSync(filePath);
    const nextMode = stats.mode | 0o111;
    if ((stats.mode & 0o111) !== 0o111) {
      fs.chmodSync(filePath, nextMode);
      console.log(`✅ [fix-node-pty] Added execute permission to ${label}`);
    }
    return true;
  } catch (error) {
    console.warn(`⚠️  [fix-node-pty] Failed to set executable bit on ${label}:`, error.message);
    return false;
  }
}

function main() {
  const nodePtyPackagePath = resolveNodePtyPackagePath();

  if (!nodePtyPackagePath) {
    console.log('ℹ️  [fix-node-pty] node-pty not found; skipping fixes');
    return;
  }

  const nodePtyBuildPath = path.join(nodePtyPackagePath, 'build');
  const debugPath = path.join(nodePtyBuildPath, 'Debug');
  const releasePath = path.join(nodePtyBuildPath, 'Release');
  const ptyNodePath = path.join(releasePath, 'pty.node');

  patchNodePtyRuntimeSources(nodePtyPackagePath);

  try {
    // Ensure helper binaries are executable for node-pty prebuild/runtime loading.
    const prebuildDir = path.join(
      nodePtyPackagePath,
      'prebuilds',
      `${process.platform}-${process.arch}`
    );
    const prebuildSpawnHelper = path.join(prebuildDir, 'spawn-helper');
    const releaseSpawnHelper = path.join(releasePath, 'spawn-helper');

    const fixedAnySpawnHelper =
      ensureExecutable(
        prebuildSpawnHelper,
        `prebuild spawn-helper (${process.platform}-${process.arch})`
      ) || ensureExecutable(releaseSpawnHelper, 'Release spawn-helper');

    if (!fixedAnySpawnHelper && process.platform !== 'win32') {
      console.log(
        '⚠️  [fix-node-pty] spawn-helper not found; node-pty may fail to spawn terminals'
      );
    }

    // Setup Debug -> Release symlink when rebuilt native binary exists.
    if (!fs.existsSync(releasePath) || !fs.existsSync(ptyNodePath)) {
      console.log('ℹ️  [fix-node-pty] Release pty.node not found; skipping Debug symlink setup');
    } else {
      if (fs.existsSync(debugPath)) {
        const stats = fs.lstatSync(debugPath);
        if (stats.isSymbolicLink()) {
          fs.unlinkSync(debugPath);
          console.log('🗑️  [fix-node-pty] Removed old Debug symlink');
        } else if (stats.isDirectory()) {
          // If it's a real directory, don't touch it
          console.log(
            '✅ [fix-node-pty] Debug directory already exists (not a symlink), keeping it'
          );
          return;
        }
      }

      // Create Debug -> Release symlink
      fs.symlinkSync('Release', debugPath, 'dir');
      console.log('✅ [fix-node-pty] Created Debug -> Release symlink for development mode');
    }
  } catch (error) {
    console.error('❌ [fix-node-pty] Failed to apply node-pty startup fixes:', error.message);
    // Don't fail startup if these fixes fail
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  patchNodePtyRuntimeSources,
  patchNodePtyAsarPathRewrites,
  resolveNodePtyPackagePath,
  stagePatchedNodePtyRuntimeSources,
};
