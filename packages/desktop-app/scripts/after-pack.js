#!/usr/bin/env node

/**
 * Electron builder afterPack hook
 * This runs after packaging to perform post-processing tasks
 */

const { ensurePodman } = require('./install-podman.js');
const { ensurePython } = require('../../../scripts/install/install-python.js');
const {
  ensurePlaywrightBrowsers,
} = require('../../../scripts/install/install-playwright-browsers.js');
const { validateMainFromAsar } = require('./validate-electron-main-bundle');
const { reportBundleSize } = require('./report-bundle-size');
const { patchNodePtyRuntimeSources } = require('./fix-node-pty-debug');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const SKIP_RUNTIME_INSTALL = process.env.AGLIT_RUN_AFTER_PACK_INSTALL !== '1';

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

// Copilot ships this framework as a bare Mach-O file. Without bundle metadata,
// codesign signs the directory but notarization rejects the contained binary.
// Supply the missing framework metadata before electron-builder signs the app.
const normalizeCopilotMediaRemoteFramework = appPath => {
  for (const arch of ['arm64', 'x64']) {
    const framework = path.join(
      appPath,
      `Contents/Resources/app.asar.unpacked/node_modules/@github/copilot-darwin-${arch}`,
      `prebuilds/darwin-${arch}/mediaremote-adapter/MediaRemoteAdapter.framework`
    );
    if (!fs.existsSync(framework)) continue;
    const info = path.join(framework, 'Resources', 'Info.plist');
    if (fs.existsSync(info)) continue;
    const entries = fs.readdirSync(framework);
    if (entries.length !== 1 || entries[0] !== 'MediaRemoteAdapter' ||
        !fs.lstatSync(path.join(framework, 'MediaRemoteAdapter')).isFile()) {
      throw new Error(`Unexpected Copilot framework layout: ${framework}`);
    }
    fs.mkdirSync(path.dirname(info));
    fs.writeFileSync(info, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>MediaRemoteAdapter</string>
<key>CFBundleIdentifier</key><string>ai.aglit.vendor.MediaRemoteAdapter</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleExecutable</key><string>MediaRemoteAdapter</string>
<key>CFBundlePackageType</key><string>FMWK</string>
</dict></plist>
`);
    log(`✅ Added missing Copilot framework metadata (${arch})`);
  }
};

/**
 * ShipIt applies quarantine/xattr changes during macOS update install.
 * If bundled files are read-only (mode 0444), ShipIt can fail with EPERM and abort update.
 * Ensure unpacked runtime payload files are user-writable before signing/zipping.
 */
const normalizeMacUpdaterWritablePermissions = appPath => {
  const unpackedBinDir = path.join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'bin'
  );

  if (!fs.existsSync(unpackedBinDir)) {
    log(`ℹ️  Updater permission normalization skipped (missing ${unpackedBinDir})`);
    return;
  }

  let updatedCount = 0;

  const ensureUserWritable = targetPath => {
    let stat;
    try {
      stat = fs.lstatSync(targetPath);
    } catch (readError) {
      warn(`⚠️  Failed to stat ${targetPath}: ${readError.message}`);
      return;
    }

    if (stat.isSymbolicLink()) {
      return;
    }

    const currentMode = stat.mode & 0o777;
    if ((currentMode & 0o200) === 0) {
      try {
        fs.chmodSync(targetPath, currentMode | 0o200);
        updatedCount += 1;
      } catch (chmodError) {
        warn(`⚠️  Failed to chmod ${targetPath}: ${chmodError.message}`);
      }
    }

    if (!stat.isDirectory()) {
      return;
    }

    let entries = [];
    try {
      entries = fs.readdirSync(targetPath);
    } catch (readdirError) {
      warn(`⚠️  Failed to read ${targetPath}: ${readdirError.message}`);
      return;
    }

    for (const entry of entries) {
      ensureUserWritable(path.join(targetPath, entry));
    }
  };

  ensureUserWritable(unpackedBinDir);
  log(
    `🔧 Normalized writable permissions for updater compatibility (updated ${updatedCount} paths)`
  );
};

const mirrorSharpLibvipsIntoFrameworks = appPath => {
  const frameworksDir = path.join(appPath, 'Contents', 'Frameworks');
  const unpackedNodeModulesDir = path.join(
    appPath,
    'Contents',
    'Resources',
    'app.asar.unpacked',
    'node_modules',
    '@img'
  );

  if (!fs.existsSync(unpackedNodeModulesDir)) {
    log(`ℹ️  Sharp libvips framework mirror skipped (missing ${unpackedNodeModulesDir})`);
    return;
  }

  const libvipsPackageDirs = fs
    .readdirSync(unpackedNodeModulesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('sharp-libvips-darwin-'))
    .map(entry => path.join(unpackedNodeModulesDir, entry.name, 'lib'))
    .filter(candidate => fs.existsSync(candidate));

  if (libvipsPackageDirs.length === 0) {
    log('ℹ️  Sharp libvips framework mirror skipped (no darwin libvips package found)');
    return;
  }

  fs.mkdirSync(frameworksDir, { recursive: true });
  let mirroredCount = 0;

  for (const libDir of libvipsPackageDirs) {
    const dylibs = fs.readdirSync(libDir).filter(file => /^libvips-cpp\..*\.dylib$/i.test(file));
    for (const dylib of dylibs) {
      const sourcePath = path.join(libDir, dylib);
      const targetPath = path.join(frameworksDir, dylib);
      fs.copyFileSync(sourcePath, targetPath);
      mirroredCount += 1;
    }
  }

  log(`📦 Mirrored ${mirroredCount} sharp libvips dylib(s) into Contents/Frameworks`);
};

const ensurePackagedMcpRuntime = appPath => {
  const resourcesDirectory = path.join(appPath, 'Contents', 'Resources');
  const plainResourcesRoot = path.join(resourcesDirectory, 'app');
  const unpackedResourcesRoot = path.join(resourcesDirectory, 'app.asar.unpacked');
  const requiredDirectories = [
    path.join('dist-electron', 'runtime'),
    path.join('dist-electron', 'desktop-app', 'standalone'),
    path.join('dist-electron', 'types'),
  ];

  if (fs.existsSync(plainResourcesRoot)) {
    for (const relativeDirectory of requiredDirectories) {
      const sourceDirectory = path.join(plainResourcesRoot, relativeDirectory);
      if (!fs.existsSync(sourceDirectory)) {
        throw new Error(`Packaged MCP source directory is missing: ${sourceDirectory}`);
      }
      const targetDirectory = path.join(unpackedResourcesRoot, relativeDirectory);
      fs.rmSync(targetDirectory, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(targetDirectory), { recursive: true });
      fs.cpSync(sourceDirectory, targetDirectory, { recursive: true, force: true });
    }
    log('📦 Mirrored managed plain-file MCP runtime into app.asar.unpacked compatibility paths');
  }

  const runtimeRoot = fs.existsSync(plainResourcesRoot) ? plainResourcesRoot : unpackedResourcesRoot;
  for (const relativeFile of ['package.json', path.join('dist', 'index.js')]) {
    const typesPath = path.join(runtimeRoot, 'node_modules', '@aglit-ai', 'types', relativeFile);
    if (!fs.existsSync(typesPath)) {
      throw new Error(`Packaged shared runtime contracts are missing: ${typesPath}`);
    }
  }

  const nodePath = path.join(unpackedResourcesRoot, 'dist-electron', 'runtime', 'node');
  const mcpServerPath = path.join(
    unpackedResourcesRoot,
    'dist-electron',
    'desktop-app',
    'standalone',
    'mcp-stdio-server.js'
  );
  if (!fs.existsSync(nodePath) || !fs.existsSync(mcpServerPath)) {
    throw new Error(`Packaged MCP runtime is incomplete under ${unpackedResourcesRoot}`);
  }
  fs.chmodSync(nodePath, 0o755);
  fs.chmodSync(mcpServerPath, 0o755);
};

const patchPackagedNodePtyRuntime = appPath => {
  const resourcesPath = path.join(appPath, 'Contents', 'Resources');
  const nodePtyPackagePaths = [
    path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'node-pty'),
    path.join(resourcesPath, 'app', 'node_modules', 'node-pty'),
  ].filter(nodePtyPackagePath => fs.existsSync(nodePtyPackagePath));
  if (nodePtyPackagePaths.length === 0) {
    throw new Error(
      `Packaged node-pty runtime is missing from asar and plain-file layouts under ${resourcesPath}`
    );
  }
  for (const nodePtyPackagePath of nodePtyPackagePaths) {
    patchNodePtyRuntimeSources(nodePtyPackagePath);
  }
  log(
    `Patched packaged node-pty helper resolution after native dependency rebuild (${nodePtyPackagePaths.length} layout${nodePtyPackagePaths.length === 1 ? '' : 's'})`
  );
};

module.exports = async function afterPack(context) {
  startTimer('afterPack');
  log('🔧 Running afterPack hook...');
  log(`📁 App path: ${context.appOutDir}`);
  log(`🎯 Platform: ${context.electronPlatformName}`);

  const macAppPath =
    context.electronPlatformName === 'darwin'
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
      : null;
  const resourcesPath = macAppPath
    ? path.join(macAppPath, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const extensionManifestPath = path.join(resourcesPath, 'chrome-extension', 'manifest.json');
  if (!fs.existsSync(extensionManifestPath)) {
    throw new Error('Packaged Chrome extension is missing; materialize packages/chrome-extension before packaging');
  }
  const extensionManifest = JSON.parse(fs.readFileSync(extensionManifestPath, 'utf8'));
  const { extensionRevisionCount, managedExtensionVersion } = require('../../../scripts/deploy/managed-chrome-extension-version.cjs');
  const repoRoot = path.resolve(__dirname, '../../..');
  const revisionCount = process.env.AGLIT_MANAGED_EXTENSION_REVISION_COUNT || extensionRevisionCount(repoRoot);
  const extensionVersion = managedExtensionVersion(extensionManifest.version, revisionCount);
  fs.writeFileSync(extensionManifestPath, `${JSON.stringify({ ...extensionManifest, version: extensionVersion }, null, 2)}\n`);
  log(`✅ Packaged shared Chrome extension v${extensionVersion}`);
  const sqliteScopeRelativePath = path.join(
    'dist-electron', 'desktop-app', 'api', 'src', 'services', 'core',
    'sqlite-storage-request-scope.cjs'
  );
  const sqliteScopePaths = ['app.asar.unpacked', 'app'].map(layout =>
    path.join(resourcesPath, layout, sqliteScopeRelativePath)
  );
  if (!sqliteScopePaths.some(file => fs.existsSync(file) && fs.statSync(file).isFile())) {
    throw new Error('Packaged SQLite worker request scope is missing from the real filesystem');
  }
  const sqliteCoreDirectory = path.dirname(sqliteScopePaths.find(file => fs.existsSync(file)));
  const sqliteWorkerPath = path.join(sqliteCoreDirectory, 'sqlite-storage-worker.cjs');
  const sqliteWorkerSource = fs.readFileSync(sqliteWorkerPath, 'utf8');
  for (const match of sqliteWorkerSource.matchAll(/require\(['"]\.\/([a-zA-Z0-9-]+\.cjs)['"]\)/g)) {
    const dependencyPath = path.join(sqliteCoreDirectory, match[1]);
    if (!fs.existsSync(dependencyPath) || !fs.statSync(dependencyPath).isFile()) {
      throw new Error(`Packaged SQLite worker dependency is missing: ${match[1]}`);
    }
  }
  if (context.electronPlatformName === 'win32') {
    const unpackedRoot = path.join(resourcesPath, 'app.asar.unpacked');
    const runtimeNode = path.join(unpackedRoot, 'dist-electron', 'runtime', 'node.exe');
    const cloudflared = path.join(unpackedRoot, 'node_modules', 'cloudflared', 'bin', 'cloudflared.exe');
    const sqlite = path.join(unpackedRoot, 'node_modules', 'better-sqlite3');
    for (const filename of [runtimeNode, cloudflared]) {
      if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        throw new Error(`Packaged Windows native runtime is missing: ${path.basename(filename)}`);
      }
    }
    // Exercise the actual N-API loader, including its current prebuild layout.
    const sqliteProbe = spawnSync(runtimeNode, ['-e',
      `const Database=require(${JSON.stringify(sqlite)});const db=new Database(':memory:');if(db.prepare('SELECT 1 AS ready').get().ready!==1)process.exit(1);db.close();`],
      { timeout: 30000, stdio: 'pipe', windowsHide: true });
    const tunnelProbe = spawnSync(cloudflared, ['--version'],
      { timeout: 15000, stdio: 'pipe', windowsHide: true });
    if (sqliteProbe.status !== 0 || tunnelProbe.status !== 0) {
      throw new Error('Packaged Windows SQLite or cloudflared native admission failed');
    }
    log('✅ Packaged Windows SQLite and cloudflared native admission passed');
  }
  if (macAppPath) {
    ensurePackagedMcpRuntime(macAppPath);
    // electron-builder may rebuild node-pty after prepare:runtime patched the source package.
    // Patch the final staged bundle as well so an already-unpacked path never becomes
    // app.asar.unpacked.unpacked and makes every PTY spawn fail with posix_spawnp.
    patchPackagedNodePtyRuntime(macAppPath);
  }

  // Skip expensive operations during local testing
  if (process.env.AGLIT_FAST_PACK === '1') {
    if (macAppPath) {
      mirrorSharpLibvipsIntoFrameworks(macAppPath);
    }
    log('⚡ Fast pack mode - skipping runtime installers and binary signing');
    endTimer('afterPack');
    return;
  }

  // Validate the packaged app.asar contains a full, parseable main bundle
  try {
    startTimer('validate app.asar main bundle');
    const productFilename = context.packager.appInfo.productFilename;
    const asarPath =
      context.electronPlatformName === 'darwin'
        ? path.join(
            context.appOutDir,
            `${productFilename}.app`,
            'Contents',
            'Resources',
            'app.asar'
          )
        : path.join(context.appOutDir, 'resources', 'app.asar');
    validateMainFromAsar(asarPath);
    log('✅ app.asar main bundle passed syntax validation');

    // Enforce reasonable bundle size before shipping
    reportBundleSize({
      appOutDir: context.appOutDir,
      productFilename,
    });
    endTimer('validate app.asar main bundle');
  } catch (error) {
    err(`❌ app.asar validation failed: ${error.message}`);
    throw error;
  }

  try {
    if (SKIP_RUNTIME_INSTALL) {
      log(
        'ℹ️  Skipping runtime dependency installers during packaging (handled by in-app setup stepper).'
      );
    } else {
      startTimer('runtime installers');
      // Ensure Python runtime is available for bundled tooling
      log('📦 Ensuring Python runtime...');
      if (typeof ensurePython === 'function') {
        const pythonReady = await ensurePython({ logPrefix: '[PythonInstaller:afterPack]' });
        if (pythonReady) {
          log('✅ Python runtime ensured');
        } else {
          warn('⚠️  Python installation skipped or failed during packaging');
        }
      } else {
        warn('⚠️  Python installer export missing during packaging step');
      }

      log('📦 Ensuring Podman runtime...');
      const podmanReady = await ensurePodman({ logPrefix: '[PodmanInstaller:afterPack]' });

      if (podmanReady) {
        log('✅ Podman runtime ensured');
      } else {
        warn('⚠️  Podman installation skipped or failed during packaging');
      }

      // Install Playwright browsers (Chromium) for browser automation
      log('📦 Installing Playwright browsers...');
      const playwrightSuccess = await ensurePlaywrightBrowsers({
        logPrefix: '[PlaywrightInstaller:afterPack]',
        bundleForDistribution: false,
      });
      if (playwrightSuccess) {
        log('✅ Playwright browsers installed locally (not bundled into the app)');
      } else {
        warn('⚠️  Playwright browser installation failed, but continuing build');
      }

      endTimer('runtime installers');
    }

    // Skip re-signing on macOS - electron-builder handles proper code signing
    // Re-signing with ad-hoc would break notarization
    if (process.platform === 'darwin') {
      log('✅ Skipping ad-hoc re-sign (electron-builder handles proper signing)');
    }

    if (context.electronPlatformName === 'darwin') {
      startTimer('normalize updater file permissions');
      const appPath = path.join(
        context.appOutDir,
        `${context.packager.appInfo.productFilename}.app`
      );
      mirrorSharpLibvipsIntoFrameworks(appPath);
      normalizeCopilotMediaRemoteFramework(appPath);
      normalizeMacUpdaterWritablePermissions(appPath);
      endTimer('normalize updater file permissions');
    }

    // Sign vendor binaries for notarization (needed for browser tools)
    if (context.electronPlatformName === 'darwin') {
      if (process.env.SKIP_CODE_SIGNING === '1') {
        log('⏭️  SKIP_CODE_SIGNING=1 - skipping vendor binary signing');
        log('✅ AfterPack completed successfully');
        endTimer('afterPack');
        return;
      }
      // Skip vendor signing if code signing is disabled (dev builds)
      if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
        log('⏭️  Skipping vendor binary signing (CSC_IDENTITY_AUTO_DISCOVERY=false)');
        log('✅ AfterPack completed successfully');
        endTimer('afterPack');
        return;
      }

      startTimer('vendor binary signing');
      log('🔏 Signing native binaries for notarization...');

      const appPath = path.join(
        context.appOutDir,
        `${context.packager.appInfo.productFilename}.app`
      );

      const vendorDirs = [
        path.join(
          appPath,
          'Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-code/vendor'
        ),
        path.join(
          appPath,
          'Contents/Resources/app.asar.unpacked/node_modules/@openai/codex/vendor'
        ),
      ];

      // Get signing identity - use Developer ID Application for notarization
      const identity = 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)';
      if (!identity) {
        warn('⚠️  No signing identity found, skipping vendor binary signing');
      } else {
        for (const vendorDir of vendorDirs) {
          if (fs.existsSync(vendorDir)) {
            log(`  📦 Signing binaries in: ${path.basename(path.dirname(vendorDir))}/vendor`);

            // Find all executable files in vendor directory
            const findResult = spawnSync('find', [vendorDir, '-type', 'f', '-perm', '+111'], {
              encoding: 'utf8',
            });

            if (findResult.status === 0 && findResult.stdout) {
              const executables = findResult.stdout.trim().split('\n').filter(Boolean);
              // Only sign macOS binaries (filter out linux/win32 binaries)
              const macosExecutables = executables.filter(
                file =>
                  file.includes('darwin') || (!file.includes('linux') && !file.includes('win32'))
              );
              log(
                `  🔍 Found ${executables.length} executable files (${macosExecutables.length} macOS binaries)`
              );

              for (const executable of macosExecutables) {
                // Sign each executable with hardened runtime
                const signResult = spawnSync(
                  'codesign',
                  [
                    '--force',
                    '--sign',
                    identity,
                    '--options',
                    'runtime',
                    '--timestamp',
                    executable,
                  ],
                  { encoding: 'utf8' }
                );

                if (signResult.status !== 0) {
                  warn(`  ⚠️  Failed to sign: ${path.relative(vendorDir, executable)}`);
                  if (signResult.stderr) {
                    warn(`      ${signResult.stderr.trim()}`);
                  }
                } else {
                  log(`  ✅ Signed: ${path.relative(vendorDir, executable)}`);
                }
              }
            }
          } else {
            log(
              `  ⏭️  Vendor directory not found: ${path.basename(path.dirname(vendorDir))}/vendor`
            );
          }
        }
        log('✅ Native binary signing completed');
      }
      endTimer('vendor binary signing');
    }

    log('✅ AfterPack completed successfully');
    endTimer('afterPack');
  } catch (error) {
    warn(`⚠️  AfterPack warning: ${error.message}`);
    if (error && error.code === 'CODESIGN_FAILED') {
      throw error;
    }
    // Don't fail the build for installation issues
  }
};
