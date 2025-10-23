#!/usr/bin/env ts-node
/**
 * Manual E2E Test Script for InstallAppTool
 *
 * Run this script to test the GIMP installation:
 * npx tsx packages/desktop-app/api/scripts/test-install-gimp.ts
 */

import 'reflect-metadata';
import { InstallAppTool } from '../src/services/tool/first-party-providers/desktop/tools/install-app';
import { DesktopService } from '../src/services/tool/first-party-providers/desktop/desktop-service';
import * as fs from 'fs';

async function testGIMPInstallation() {
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║  E2E Test: InstallAppTool with GIMP DMG               ║');
  console.log('╚════════════════════════════════════════════════════════╝\n');

  // Check prerequisites
  const dmgPath = `${process.env.HOME}/Downloads/gimp-3.0.6-arm64.dmg`;

  console.log('📋 Prerequisites Check:');
  console.log(`  DMG Path: ${dmgPath}`);

  if (!fs.existsSync(dmgPath)) {
    console.error(`  ❌ DMG file not found at ${dmgPath}`);
    console.error('  Please download GIMP first.\n');
    process.exit(1);
  }
  console.log('  ✅ DMG file exists\n');

  // Check existing installation
  const appPath = '/Applications/GIMP.app';
  const appExists = fs.existsSync(appPath);
  console.log('📦 Current Status:');
  console.log(`  GIMP installed: ${appExists ? '✅ Yes' : '❌ No'}`);
  if (appExists) {
    const stats = fs.statSync(appPath);
    console.log(`  Installation date: ${stats.mtime.toLocaleString()}`);
  }
  console.log('');

  // Create tool instance
  console.log('🔧 Initializing tool...');
  const desktopService = new DesktopService();
  const tool = new InstallAppTool(desktopService);
  console.log('  ✅ Tool initialized\n');

  // Execute installation
  console.log('🚀 Starting installation...\n');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  try {
    const startTime = Date.now();

    const result = await tool.execute({
      dmgPath: '~/Downloads/gimp-3.0.6-arm64.dmg',
    });

    const duration = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
    console.log('📊 Installation Result:\n');
    console.log(`  Duration: ${duration}s`);
    console.log(`  Status: ${result.isError ? '❌ Failed' : '✅ Success'}\n`);

    if (result.content && result.content[0]) {
      console.log('📝 Output:');
      console.log('─────────────────────────────────────────────────────');
      console.log(result.content[0].text);
      console.log('─────────────────────────────────────────────────────\n');
    }

    if (result._meta) {
      console.log('✨ Metadata:');
      console.log(`  App Name: ${result._meta.appName}`);
      console.log(`  Destination: ${result._meta.destinationPath}`);
      console.log(`  Replaced existing: ${result._meta.replaced ? 'Yes' : 'No'}`);
      console.log(`  Timestamp: ${result._meta.timestamp}\n`);
    }

    // Verify installation
    console.log('🔍 Verification:');
    const nowExists = fs.existsSync(appPath);
    console.log(`  GIMP at /Applications: ${nowExists ? '✅ Yes' : '❌ No'}`);

    if (nowExists) {
      const stats = fs.statSync(appPath);
      console.log(`  New installation date: ${stats.mtime.toLocaleString()}`);
    }
    console.log('');

    if (result.isError) {
      console.log('❌ TEST FAILED\n');
      process.exit(1);
    } else {
      console.log('✅ TEST PASSED - GIMP installed successfully!\n');
      process.exit(0);
    }
  } catch (error: any) {
    console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
    console.error('❌ TEST FAILED with exception:\n');
    console.error(`  Error: ${error.message}`);

    if (error.stack) {
      console.error('\n📚 Stack trace:');
      console.error(error.stack);
    }

    console.log('');
    process.exit(1);
  }
}

// Run the test
testGIMPInstallation().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
