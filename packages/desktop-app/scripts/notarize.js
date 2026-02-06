#!/usr/bin/env node

/**
 * Notarization script for electron-builder
 * This is called as an afterSign hook
 */

const path = require('path');
const { spawn } = require('child_process');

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

function shouldRunParallelSparkleGeneration() {
  if (process.platform !== 'darwin') {
    return false;
  }
  if ((process.env.AGLIT_PARALLEL_SPARKLE || '').trim() !== '1') {
    return false;
  }
  if ((process.env.AGLIT_DISABLE_SPARKLE || '').trim() === '1') {
    return false;
  }
  if (!(process.env.AGLIT_DEPLOY_VERSION || '').trim()) {
    return false;
  }
  return true;
}

function startParallelSparkleGeneration() {
  const scriptPath = path.join(__dirname, 'generate-sparkle-artifacts.js');
  log('✨ Starting parallel Sparkle artifact generation...');
  const child = spawn(process.execPath, [scriptPath], {
    cwd: path.join(__dirname, '..'),
    env: process.env,
    stdio: 'inherit',
  });

  const done = new Promise(resolve => {
    child.on('close', code => resolve({ code: Number(code || 0) }));
    child.on('error', error => resolve({ code: 1, error }));
  });

  return { child, done };
}

exports.default = async function notarizing(context) {
  const { electronPlatformName, appOutDir } = context;

  // Only notarize macOS builds
  if (electronPlatformName !== 'darwin') {
    log('⏭️  Skipping notarization (not macOS)');
    return;
  }

  // Skip if explicitly disabled
  if (process.env.APPLE_SKIP_NOTARIZE === '1') {
    log('⏭️  Skipping notarization (APPLE_SKIP_NOTARIZE=1)');
    return;
  }

  // Skip if code signing is disabled (local testing)
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
    log('⏭️  Skipping notarization (CSC_IDENTITY_AUTO_DISCOVERY=false)');
    return;
  }

  // Get credentials from environment
  const appleId = process.env.APPLE_ID;
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;

  if (!appleId || !appleIdPassword || !teamId) {
    log('⏭️  Skipping notarization (missing credentials)');
    log('   Set APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID to enable');
    return;
  }

  const importResult = await import('@electron/notarize');
  const notarize = importResult.notarize ?? importResult.default?.notarize ?? importResult.default;
  if (typeof notarize !== 'function') {
    log('⏭️  Skipping notarization (notarize helper unavailable)');
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${appName}.app`);
  const parallelSparkleTask = shouldRunParallelSparkleGeneration()
    ? startParallelSparkleGeneration()
    : null;

  startTimer('notarization');
  log('🔐 Starting notarization...');
  log(`   App: ${appPath}`);
  log(`   Apple ID: ${appleId}`);
  log(`   Team ID: ${teamId}`);
  log('   Tool: notarytool');

  // Clean up any stray .cstemp files left by codesign
  startTimer('notarization cleanup');
  log('🧹 Cleaning up temporary codesign files...');
  try {
    const { execSync } = require('child_process');
    execSync(`find "${appPath}" -name "*.cstemp" -delete`, { stdio: 'pipe' });
    log('✅ Cleanup completed');
  } catch (error) {
    warn('⚠️  Cleanup skipped (no temp files found)');
  }
  endTimer('notarization cleanup');

  const maxRetries = Number(process.env.AGLIT_NOTARIZE_RETRIES || '3');
  const retryDelayMs = Number(process.env.AGLIT_NOTARIZE_RETRY_DELAY_MS || '30000');

  const isTimeoutError = error => {
    const message = String(error?.message || error);
    return (
      message.includes('timed out') ||
      message.includes('NSURLErrorDomain Code=-1001') ||
      message.includes('HTTPError(statusCode: nil') ||
      message.includes('The request timed out')
    );
  };

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      startTimer(`notarization attempt ${attempt}`);
      await notarize({
        appPath,
        appleId,
        appleIdPassword,
        teamId,
        tool: 'notarytool',
      });

      endTimer(`notarization attempt ${attempt}`);
      log('✅ Notarization submitted and completed successfully!');
      if (parallelSparkleTask) {
        log('⏳ Waiting for parallel Sparkle generation...');
        const sparkleResult = await parallelSparkleTask.done;
        if (sparkleResult.code === 0) {
          log('✅ Parallel Sparkle generation completed.');
        } else {
          const reason = sparkleResult.error
            ? String(sparkleResult.error?.message || sparkleResult.error)
            : `exit code ${sparkleResult.code}`;
          warn(`⚠️ Parallel Sparkle generation failed (${reason}). Deploy script will retry.`);
        }
      }
      endTimer('notarization');
      return;
    } catch (error) {
      endTimer(`notarization attempt ${attempt}`);
      // Check if it's a stapling error (stapling errors happen after successful notarization)
      if (error.message && error.message.includes('staple') && error.message.includes('code: 65')) {
        log('✅ Notarization completed successfully!');
        warn(
          '⚠️  Stapling failed (this is non-fatal). The app is notarized but the ticket needs to be stapled manually.'
        );
        log('   You can staple manually with:');
        log(`   xcrun stapler staple "${appPath}"`);
        log(
          '   Or wait a few minutes and the build system will staple automatically on next build.'
        );
        endTimer('notarization');
        // Don't throw - stapling failure is non-fatal
        return;
      }

      if (attempt < maxRetries && isTimeoutError(error)) {
        const delay = retryDelayMs * attempt;
        warn(
          `⚠️  Notarization timeout (attempt ${attempt}/${maxRetries}). Retrying in ${
            delay / 1000
          }s...`
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      err(`❌ Notarization failed: ${error.message}`);

      // Provide helpful debugging info
      if (error.message.includes('Invalid') || error.message.includes('code signing')) {
        err('💡 The app may have code signing issues. Common causes:');
        err('   1. App contains unsigned binaries or libraries');
        err('   2. Entitlements are missing or incorrect');
        err('   3. Hardened runtime is not enabled properly');
        err('Check the detailed error above for specific files causing issues.');
      }

      throw error;
    }
  }

  throw new Error('Notarization failed after all retry attempts.');
};
