#!/usr/bin/env node

/**
 * Electron builder afterPack hook
 * This runs after packaging to perform post-processing tasks
 */

const { ensurePython } = require('../../../scripts/install/install-python.js');
const { validateMainFromAsar } = require('./validate-electron-main-bundle');
const { reportBundleSize, assertDesktopPackageContents } = require('./report-bundle-size');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { assertWindowsClaudePair, assertPackagedWindowsClaude } = require('./utils/windows-claude-package.cjs');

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
  const mcpBundlePath = path.join(path.dirname(mcpServerPath), 'mcp-stdio-server.bundle.js');
  if (!fs.existsSync(nodePath) || !fs.existsSync(mcpServerPath) || !fs.existsSync(mcpBundlePath)) {
    throw new Error(`Packaged MCP runtime is incomplete under ${unpackedResourcesRoot}`);
  }
  fs.chmodSync(nodePath, 0o755);
  fs.chmodSync(mcpServerPath, 0o755);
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
  if (macAppPath) {
    const macNames = require('../../../scripts/deploy/macos-app-display-name.cjs');
    const selectedEnvironment = context.packager.config.extraMetadata?.aglitDesktopEnvironment;
    const environment = selectedEnvironment
      ? require('../shared/desktop-environment.cjs').validate(selectedEnvironment) : null;
    const flavor = environment ? 'desktop-' + environment.environment : undefined;
    macNames.assertMacAppHelperLookup(macAppPath, flavor);
    macNames.localizeMacAppDisplayName(macAppPath, flavor || 'computer-use');
  }
  const resourcesPath = macAppPath
    ? path.join(macAppPath, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  if (context.electronPlatformName === 'win32') {
    const scoped = context.packager.config.extraMetadata?.aglitDesktopEnvironment;
    if (scoped) {
      const { environment } = require('../shared/desktop-environment.cjs').validate(scoped);
      fs.copyFileSync(
        path.resolve(__dirname, '../../../assets/icons', `icon-${environment}.ico`),
        path.join(resourcesPath, 'assets/icons/icon.ico')
      );
    }
    require('./utils/windows-ssh-runtime.cjs').verifyWindowsSshFiles(path.join(resourcesPath, 'app.asar.unpacked'));
    require('./utils/windows-system-prompt-resource.cjs').prepareWindowsSystemPromptResource(resourcesPath);
    await require('../../../scripts/deploy/windows-app-branding.cjs').brandUnsignedWindowsApp(context, require);
    // The pinned builder otherwise copies this helper only when NSIS packages
    // appOutDir, after ZIP can already have snapshotted it. Reuse that target's
    // cached copy/sign promise so neither target later changes the shared tree.
    if (!Array.isArray(context.targets)) throw new Error('Windows packaging targets are required');
    for (const target of context.targets.filter(target => ['nsis', 'nsis-web', 'portable'].includes(target.name))) {
      const helper = target.packageHelper?.elevateHelper;
      if (target.packager !== context.packager || !helper || typeof helper.copy !== 'function') {
        throw new Error('Pinned NSIS elevation helper is required');
      }
      await helper.copy(context.appOutDir, target);
    }
    log('Verified Windows elevation helper preparation before artifact targets.');
  }
  if (macAppPath && (context.arch === 1 || context.arch === 'x64')) {
    require('./utils/intel-mac-cloudflared.cjs').prepareIntelTunnel(resourcesPath);
  }
  assertDesktopPackageContents({ resourcesPath, platform: context.electronPlatformName, arch: context.arch });
  log('Verified removed provider, duplicate and foreign native payloads are absent.');
  if (macAppPath) {
    require('./utils/packaged-runtime-module-closure.cjs').assertPackagedRuntimeModuleClosure(
      path.join(resourcesPath, 'app.asar.unpacked')
    );
    log('Verified sealed SDK transitive imports and WebSocket runtime with packaged Node.');
  }
  const { verifySharedChromeResources } = require('../../../scripts/deploy/managed-chrome-extension-version.cjs');
  verifySharedChromeResources(context, resourcesPath);
  log('Verified exact shared Chrome extension resources before signing.');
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
    if (context.arch === 1 && (process.env.AGLIT_BUNDLE_RUNTIME_TOOLS || '').trim() !== '0') {
      if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
        assertPackagedWindowsClaude(resourcesPath);
      } else {
        assertWindowsClaudePair(path.join(unpackedRoot, 'node_modules'));
      }
    }
    const runtimeNode = path.join(unpackedRoot, 'dist-electron', 'runtime', 'node.exe');
    const cloudflared = path.join(unpackedRoot, 'node_modules', 'cloudflared', 'bin', 'cloudflared.exe');
    if (context.arch === 1) require('./utils/windows-cloudflared-package.cjs').assertWindowsCloudflared(path.join(unpackedRoot, 'node_modules'));
    const sqlite = path.join(unpackedRoot, 'node_modules', 'better-sqlite3');
    for (const filename of [runtimeNode, cloudflared]) {
      if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        throw new Error(`Packaged Windows native runtime is missing: ${path.basename(filename)}`);
      }
    }
    // Exercise the actual N-API loader, including its current prebuild layout.
    const sqliteProbe = spawnSync(path.toNamespacedPath(runtimeNode), ['-e',
      `const Database=require(${JSON.stringify(sqlite)});const db=new Database(':memory:');if(db.prepare('SELECT 1 AS ready').get().ready!==1)process.exit(1);db.close();`],
      { timeout: 30000, stdio: 'pipe', windowsHide: true });
    const tunnelProbe = spawnSync(path.toNamespacedPath(cloudflared), ['--version'],
      { timeout: 15000, stdio: 'pipe', windowsHide: true });
    if (sqliteProbe.status !== 0 || tunnelProbe.status !== 0) {
      throw new Error('Packaged Windows SQLite or cloudflared native admission failed');
    }
    log('✅ Packaged Windows SQLite and cloudflared native admission passed');
  }
  if (macAppPath) {
    ensurePackagedMcpRuntime(macAppPath);
    // The builder's final copy path allocates private data even for shared inputs.
    // Re-share only this original, unsigned producer stage before signing/sealing.
    const { sharePackagedMacInputs } = require('./utils/native-packaged-input-sharing.cjs');
    const shared = sharePackagedMacInputs(context);
    log(`Native final App input sharing: ${shared.skipped || shared.records.length + ' exact inputs'}`);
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
    reportBundleSize({ resourcesPath });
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
      const signing = require('./utils/managed-macos-signing-keychain');
      try { signing.prepareManagedMacSigningKeychain(); } catch { throw Object.assign(new Error('Unattended vendor signing context unavailable'), {code:'CODESIGN_FAILED'}); }
      const signingContext = signing.signingEnvironment();
      const identity = signingContext.CSC_NAME;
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
                    '--keychain',
                    signingContext.CSC_KEYCHAIN,
                    '--sign',
                    identity,
                    '--options',
                    'runtime',
                    '--timestamp',
                    executable,
                  ],
                  { encoding: 'utf8' }
                );

                if (signResult.error || signResult.status !== 0) {
                  throw Object.assign(new Error('Unattended vendor signing failed'), {code:'CODESIGN_FAILED'});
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
