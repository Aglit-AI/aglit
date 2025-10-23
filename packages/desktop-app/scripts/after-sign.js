#!/usr/bin/env node

/**
 * After-sign hook for electron-builder
 * Handles notarization of macOS builds
 */

const { notarize } = require('@electron/notarize');
const path = require('path');

module.exports = async function afterSign(context) {
  const { electronPlatformName, appOutDir } = context;

  // Only notarize macOS builds
  if (electronPlatformName !== 'darwin') {
    console.log('⏭️  Skipping notarization (not macOS)');
    return;
  }

  // Check if we have the required credentials
  const appleId = process.env.APPLE_ID;
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;

  if (!appleId || !appleIdPassword || !teamId) {
    console.log('⚠️  Skipping notarization - missing credentials in .env.local');
    console.log('   Required: APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID');
    console.log('   The app will be signed but not notarized.');
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${appName}.app`);

  console.log('🔐 Starting notarization...');
  console.log(`   App: ${appPath}`);
  console.log(`   Apple ID: ${appleId}`);
  console.log(`   Team ID: ${teamId}`);

  try {
    await notarize({
      appPath,
      appleId,
      appleIdPassword,
      teamId,
      tool: 'notarytool'
    });

    console.log('✅ Notarization successful!');
  } catch (error) {
    console.error('❌ Notarization failed:', error.message);
    console.error('   The app cannot be distributed without notarization.');
    console.error('   Users will see "damaged app" warnings on macOS.');
    throw new Error(`Notarization failed: ${error.message}`);
  }
};
