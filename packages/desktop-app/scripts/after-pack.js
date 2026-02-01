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

module.exports = async function afterPack(context) {
  console.log('🔧 Running afterPack hook...');
  console.log(`📁 App path: ${context.appOutDir}`);
  console.log(`🎯 Platform: ${context.electronPlatformName}`);

  // Skip expensive operations during local testing
  if (process.env.AGLIT_FAST_PACK === '1') {
    console.log('⚡ Fast pack mode - skipping runtime installers and binary signing');
    return;
  }

  // Validate the packaged app.asar contains a full, parseable main bundle
  try {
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
    console.log('✅ app.asar main bundle passed syntax validation');

    // Enforce reasonable bundle size before shipping
    reportBundleSize({
      appOutDir: context.appOutDir,
      productFilename,
    });
  } catch (error) {
    console.error('❌ app.asar validation failed:', error.message);
    throw error;
  }

  try {
    if (SKIP_RUNTIME_INSTALL) {
      console.log(
        'ℹ️  Skipping runtime dependency installers during packaging (handled by in-app setup stepper).'
      );
    } else {
      // Ensure Python runtime is available for bundled tooling
      console.log('📦 Ensuring Python runtime...');
      if (typeof ensurePython === 'function') {
        const pythonReady = await ensurePython({ logPrefix: '[PythonInstaller:afterPack]' });
        if (pythonReady) {
          console.log('✅ Python runtime ensured');
        } else {
          console.warn('⚠️  Python installation skipped or failed during packaging');
        }
      } else {
        console.warn('⚠️  Python installer export missing during packaging step');
      }

      console.log('📦 Ensuring Podman runtime...');
      const podmanReady = await ensurePodman({ logPrefix: '[PodmanInstaller:afterPack]' });

      if (podmanReady) {
        console.log('✅ Podman runtime ensured');
      } else {
        console.warn('⚠️  Podman installation skipped or failed during packaging');
      }

      // Install Playwright browsers (Chromium) for browser automation
      console.log('📦 Installing Playwright browsers...');
      const playwrightSuccess = await ensurePlaywrightBrowsers({
        logPrefix: '[PlaywrightInstaller:afterPack]',
        bundleForDistribution: false,
      });
      if (playwrightSuccess) {
        console.log('✅ Playwright browsers installed locally (not bundled into the app)');
      } else {
        console.warn('⚠️  Playwright browser installation failed, but continuing build');
      }

      // Setup vision dependencies (Python packages and YOLO model)
      console.log('📦 Setting up vision dependencies...');
      const setupVisionScript = path.join(__dirname, 'setup-vision-assets.js');
      if (fs.existsSync(setupVisionScript)) {
        const visionResult = spawnSync('node', [setupVisionScript], {
          stdio: 'inherit',
          cwd: path.dirname(__dirname),
        });
        if (visionResult.status === 0) {
          console.log('✅ Vision dependencies installed successfully');
        } else {
          console.warn('⚠️  Vision setup failed, detector will use fallback mode');
        }
      } else {
        console.warn('⚠️  Vision setup script not found, skipping');
      }
    }

    // Skip re-signing on macOS - electron-builder handles proper code signing
    // Re-signing with ad-hoc would break notarization
    if (process.platform === 'darwin') {
      console.log('✅ Skipping ad-hoc re-sign (electron-builder handles proper signing)');
    }

    // Sign vendor binaries for notarization (needed for browser tools)
    if (context.electronPlatformName === 'darwin') {
      if (process.env.SKIP_CODE_SIGNING === '1') {
        console.log('⏭️  SKIP_CODE_SIGNING=1 - skipping vendor binary signing');
        console.log('✅ AfterPack completed successfully');
        return;
      }
      // Skip vendor signing if code signing is disabled (dev builds)
      if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
        console.log('⏭️  Skipping vendor binary signing (CSC_IDENTITY_AUTO_DISCOVERY=false)');
        console.log('✅ AfterPack completed successfully');
        return;
      }

      console.log('🔏 Signing native binaries for notarization...');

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
        console.warn('⚠️  No signing identity found, skipping vendor binary signing');
      } else {
        for (const vendorDir of vendorDirs) {
          if (fs.existsSync(vendorDir)) {
            console.log(
              `  📦 Signing binaries in: ${path.basename(path.dirname(vendorDir))}/vendor`
            );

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
              console.log(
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
                  console.warn(`  ⚠️  Failed to sign: ${path.relative(vendorDir, executable)}`);
                  if (signResult.stderr) {
                    console.warn(`      ${signResult.stderr.trim()}`);
                  }
                } else {
                  console.log(`  ✅ Signed: ${path.relative(vendorDir, executable)}`);
                }
              }
            }
          } else {
            console.log(
              `  ⏭️  Vendor directory not found: ${path.basename(path.dirname(vendorDir))}/vendor`
            );
          }
        }
        console.log('✅ Native binary signing completed');
      }
    }

    console.log('✅ AfterPack completed successfully');
  } catch (error) {
    console.warn('⚠️  AfterPack warning:', error.message);
    if (error && error.code === 'CODESIGN_FAILED') {
      throw error;
    }
    // Don't fail the build for installation issues
  }
};
