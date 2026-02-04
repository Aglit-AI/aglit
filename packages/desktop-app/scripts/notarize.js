#!/usr/bin/env node

/**
 * Notarization script for electron-builder
 * This is called as an afterSign hook
 */

const path = require('path');

exports.default = async function notarizing(context) {
  const { electronPlatformName, appOutDir } = context;

  // Only notarize macOS builds
  if (electronPlatformName !== 'darwin') {
    console.log('⏭️  Skipping notarization (not macOS)');
    return;
  }

  // Skip if explicitly disabled
  if (process.env.APPLE_SKIP_NOTARIZE === '1') {
    console.log('⏭️  Skipping notarization (APPLE_SKIP_NOTARIZE=1)');
    return;
  }

  // Skip if code signing is disabled (local testing)
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
    console.log('⏭️  Skipping notarization (CSC_IDENTITY_AUTO_DISCOVERY=false)');
    return;
  }

  // Get credentials from environment
  const appleId = process.env.APPLE_ID;
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;

  if (!appleId || !appleIdPassword || !teamId) {
    console.log('⏭️  Skipping notarization (missing credentials)');
    console.log('   Set APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID to enable');
    return;
  }

  const importResult = await import('@electron/notarize');
  const notarize = importResult.notarize ?? importResult.default?.notarize ?? importResult.default;
  if (typeof notarize !== 'function') {
    console.log('⏭️  Skipping notarization (notarize helper unavailable)');
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${appName}.app`);

  console.log('\n🔐 Starting notarization...');
  console.log(`   App: ${appPath}`);
  console.log(`   Apple ID: ${appleId}`);
  console.log(`   Team ID: ${teamId}`);
  console.log(`   Tool: notarytool\n`);

  // Clean up any stray .cstemp files left by codesign
  console.log('🧹 Cleaning up temporary codesign files...');
  try {
    const { execSync } = require('child_process');
    execSync(`find "${appPath}" -name "*.cstemp" -delete`, { stdio: 'pipe' });
    console.log('✅ Cleanup completed\n');
  } catch (error) {
    console.log('⚠️  Cleanup skipped (no temp files found)\n');
  }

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
      await notarize({
        appPath,
        appleId,
        appleIdPassword,
        teamId,
        tool: 'notarytool',
      });

      console.log('✅ Notarization submitted and completed successfully!\n');
      return;
    } catch (error) {
      // Check if it's a stapling error (stapling errors happen after successful notarization)
      if (error.message && error.message.includes('staple') && error.message.includes('code: 65')) {
        console.log('✅ Notarization completed successfully!');
        console.warn(
          '⚠️  Stapling failed (this is non-fatal). The app is notarized but the ticket needs to be stapled manually.'
        );
        console.log('   You can staple manually with:');
        console.log(`   xcrun stapler staple "${appPath}"`);
        console.log(
          '\n   Or wait a few minutes and the build system will staple automatically on next build.\n'
        );
        // Don't throw - stapling failure is non-fatal
        return;
      }

      if (attempt < maxRetries && isTimeoutError(error)) {
        const delay = retryDelayMs * attempt;
        console.warn(
          `⚠️  Notarization timeout (attempt ${attempt}/${maxRetries}). Retrying in ${
            delay / 1000
          }s...`
        );
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      console.error('\n❌ Notarization failed:', error.message);

      // Provide helpful debugging info
      if (error.message.includes('Invalid') || error.message.includes('code signing')) {
        console.error('\n💡 The app may have code signing issues. Common causes:');
        console.error('   1. App contains unsigned binaries or libraries');
        console.error('   2. Entitlements are missing or incorrect');
        console.error('   3. Hardened runtime is not enabled properly');
        console.error('\nCheck the detailed error above for specific files causing issues.');
      }

      throw error;
    }
  }

  throw new Error('Notarization failed after all retry attempts.');
};
