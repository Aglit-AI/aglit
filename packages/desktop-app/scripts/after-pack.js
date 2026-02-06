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

module.exports = async function afterPack(context) {
  startTimer('afterPack');
  log('🔧 Running afterPack hook...');
  log(`📁 App path: ${context.appOutDir}`);
  log(`🎯 Platform: ${context.electronPlatformName}`);

  // Skip expensive operations during local testing
  if (process.env.AGLIT_FAST_PACK === '1') {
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

      // Setup vision dependencies (Python packages and YOLO model)
      log('📦 Setting up vision dependencies...');
      const setupVisionScript = path.join(__dirname, 'setup-vision-assets.js');
      if (fs.existsSync(setupVisionScript)) {
        const visionResult = spawnSync('node', [setupVisionScript], {
          stdio: 'inherit',
          cwd: path.dirname(__dirname),
        });
        if (visionResult.status === 0) {
          log('✅ Vision dependencies installed successfully');
        } else {
          warn('⚠️  Vision setup failed, detector will use fallback mode');
        }
      } else {
        warn('⚠️  Vision setup script not found, skipping');
      }
      endTimer('runtime installers');
    }

    // Ensure Sparkle.framework is embedded for Sparkle CLI updates
    if (context.electronPlatformName === 'darwin' && process.env.AGLIT_DISABLE_SPARKLE !== '1') {
      startTimer('sparkle framework embed');
      const appPath = path.join(
        context.appOutDir,
        `${context.packager.appInfo.productFilename}.app`
      );
      const sparkleFrameworkSrc = path.join(
        appPath,
        'Contents',
        'Resources',
        'sparkle-cli',
        'sparkle.app',
        'Contents',
        'Frameworks',
        'Sparkle.framework'
      );
      const sparkleFrameworkDest = path.join(
        appPath,
        'Contents',
        'Frameworks',
        'Sparkle.framework'
      );

      if (fs.existsSync(sparkleFrameworkSrc)) {
        fs.rmSync(sparkleFrameworkDest, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(sparkleFrameworkDest), { recursive: true });
        fs.cpSync(sparkleFrameworkSrc, sparkleFrameworkDest, {
          recursive: true,
          dereference: false,
          // Preserve original relative symlink targets inside the framework.
          // Without this, Node rewrites them to absolute paths and codesign fails.
          verbatimSymlinks: true,
        });
        log('✅ Sparkle.framework embedded into app bundle');
      } else {
        warn(`⚠️  Sparkle.framework not found at ${sparkleFrameworkSrc}`);
      }
      endTimer('sparkle framework embed');
    }

    // Skip re-signing on macOS - electron-builder handles proper code signing
    // Re-signing with ad-hoc would break notarization
    if (process.platform === 'darwin') {
      log('✅ Skipping ad-hoc re-sign (electron-builder handles proper signing)');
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
