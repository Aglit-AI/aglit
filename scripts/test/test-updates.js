#!/usr/bin/env node

/**
 * Test script for auto-updater functionality
 * Verifies that the update system is properly configured
 */

const fs = require('fs');
const path = require('path');

console.log('🧪 Testing Auto-Updater Configuration\n');

// Test 1: Check package.json configuration
console.log('1️⃣ Checking desktop app package.json configuration...');
const packagePath = path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'package.json');
const package = require(packagePath);

const requiredFields = {
  'name': package.name,
  'version': package.version,
  'main': package.main,
  'build.appId': package.build?.appId,
  'build.publish.provider': package.build?.publish?.[0]?.provider,
  'dependencies.electron-updater': package.dependencies?.['electron-updater']
};

let passed = 0;
let total = Object.keys(requiredFields).length;

for (const [field, value] of Object.entries(requiredFields)) {
  if (value) {
    console.log(`  ✅ ${field}: ${value}`);
    passed++;
  } else {
    console.log(`  ❌ ${field}: Missing or undefined`);
  }
}

console.log(`  📊 Package.json: ${passed}/${total} checks passed\n`);

// Test 2: Check build files
console.log('2️⃣ Checking build configuration files...');
const buildFiles = [
  'build/entitlements.mac.plist',
  // Release/deploy is handled via local scripts (GitHub Actions workflows removed).
  'packages/desktop-app/scripts/release.js',
  'packages/desktop-app/scripts/deploy.js'
];

let buildFilesFound = 0;
for (const file of buildFiles) {
  const filePath = path.join(__dirname, '..', '..', file);
  if (fs.existsSync(filePath)) {
    console.log(`  ✅ ${file}: Found`);
    buildFilesFound++;
  } else {
    console.log(`  ❌ ${file}: Missing`);
  }
}

console.log(`  📊 Build files: ${buildFilesFound}/${buildFiles.length} found\n`);

// Test 3: Check source files
console.log('3️⃣ Checking auto-updater source files...');
const sourceFiles = [
  'packages/desktop-app/api/src/services/core/auto-updater-service.ts',
  'packages/desktop-app/src/hooks/useAutoUpdater.ts',
  'packages/desktop-app/src/components/UpdateNotification.tsx',
  'packages/desktop-app/electron/preload.ts' // Should contain updater API
];

let sourceFilesFound = 0;
for (const file of sourceFiles) {
  const filePath = path.join(__dirname, '..', '..', file);
  if (fs.existsSync(filePath)) {
    console.log(`  ✅ ${file}: Found`);
    sourceFilesFound++;
  } else {
    console.log(`  ❌ ${file}: Missing`);
  }
}

console.log(`  📊 Source files: ${sourceFilesFound}/${sourceFiles.length} found\n`);

// Test 4: Check TypeScript types
console.log('4️⃣ Checking TypeScript definitions...');
const electronDtsPath = path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'src', 'electron.d.ts');
if (fs.existsSync(electronDtsPath)) {
  const electronDts = fs.readFileSync(electronDtsPath, 'utf8');
  const hasUpdaterTypes = electronDts.includes('updater:');

  if (hasUpdaterTypes) {
    console.log('  ✅ electron.d.ts: Contains updater type definitions');
  } else {
    console.log('  ❌ electron.d.ts: Missing updater type definitions');
  }
} else {
  console.log('  ❌ electron.d.ts: File not found');
}

// Test 5: Check main.ts integration
console.log('\n5️⃣ Checking main process integration...');
const mainTsPath = path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'electron', 'main.ts');
if (fs.existsSync(mainTsPath)) {
  const mainTs = fs.readFileSync(mainTsPath, 'utf8');
  const checks = {
    'AutoUpdaterService import': mainTs.includes('AutoUpdaterService'),
    'setupAutoUpdaterHandlers call': mainTs.includes('setupAutoUpdaterHandlers'),
    'autoUpdaterService initialization': mainTs.includes('autoUpdaterService = new AutoUpdaterService')
  };

  let mainIntegrationPassed = 0;
  for (const [check, passed] of Object.entries(checks)) {
    if (passed) {
      console.log(`  ✅ ${check}: Found`);
      mainIntegrationPassed++;
    } else {
      console.log(`  ❌ ${check}: Missing`);
    }
  }

  console.log(`  📊 Main integration: ${mainIntegrationPassed}/${Object.keys(checks).length} checks passed`);
} else {
  console.log('  ❌ main.ts: File not found');
}

// Test 6: Environment variables (optional)
console.log('\n6️⃣ Checking environment setup...');
const envChecks = {
  'NODE_ENV': process.env.NODE_ENV || 'development',
  'CSC_LINK': process.env.CSC_LINK ? '***CONFIGURED***' : 'Not set (OK for development)',
  'GITHUB_TOKEN': process.env.GITHUB_TOKEN ? '***CONFIGURED***' : 'Not set (OK for development)'
};

for (const [key, value] of Object.entries(envChecks)) {
  console.log(`  ℹ️  ${key}: ${value}`);
}

// Summary
console.log('\n📋 Summary:');
const totalTests = 6;
const passedTests = Math.floor((passed / total) + buildFilesFound / buildFiles.length + sourceFilesFound / sourceFiles.length);

if (passedTests >= 4) {
  console.log('✅ Auto-updater configuration looks good!');
  console.log('\n🚀 Next steps:');
  console.log('1. Test in development: pnpm run dev');
  console.log('2. Create a test release: pnpm run release:patch');
  console.log('3. Set up code signing certificates for production');
} else {
  console.log('❌ Auto-updater configuration needs attention');
  console.log('Please check the failed tests above.');
}

console.log('\n💡 Development notes:');
console.log('- Auto-updates are disabled in development mode');
console.log('- Use Settings > Updates to manually check for updates');
console.log('- Notifications will appear in the top-right corner');
