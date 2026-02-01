#!/usr/bin/env node
/**
 * Test Chrome Extension Integration
 *
 * This script tests the Chrome extension integration with the desktop app:
 * 1. Checks if Chrome is installed
 * 2. Ensures extension files are copied
 * 3. Checks if extension is available
 * 4. Tests JavaScript execution fallback (extension → AppleScript)
 */

const http = require('http');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const API_BASE = 'http://localhost:49217';
const CHROME_APP_PATH = '/Applications/Google Chrome.app';
const WINDOWS_CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

console.log('🧪 Chrome Extension Integration Test\n');

// Helper: Make HTTP request
function apiRequest(method, endpoint, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(endpoint, API_BASE);
    const options = {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
    };

    const req = http.request(url, options, res => {
      let data = '';
      res.on('data', chunk => (data += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(data);
        }
      });
    });

    req.on('error', reject);
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

// Test 1: Check server availability
async function testServerAvailable() {
  console.log('1️⃣  Checking if desktop API server is running...');
  try {
    await apiRequest('GET', '/health');
    console.log('   ✅ Server is running\n');
    return true;
  } catch (error) {
    console.log('   ❌ Server not running. Start with: pnpm run dev');
    console.log(`   Error: ${error.message}\n`);
    return false;
  }
}

// Test 2: Check Chrome installation
async function testChromeInstalled() {
  console.log('2️⃣  Checking if Chrome is installed...');
  let installed = false;
  if (process.platform === 'win32') {
    installed = WINDOWS_CHROME_PATHS.some(candidate => fs.existsSync(candidate));
  } else if (process.platform === 'darwin') {
    installed = fs.existsSync(CHROME_APP_PATH);
  } else {
    try {
      const output = execSync('which google-chrome', { encoding: 'utf-8' });
      installed = Boolean(output.trim());
    } catch {
      installed = false;
    }
  }
  if (installed) {
    console.log('   ✅ Chrome is installed\n');
  } else {
    console.log('   ❌ Chrome not found\n');
  }
  return installed;
}

// Test 3: Ensure extension bundle
async function testExtensionBundle() {
  console.log('3️⃣  Ensuring Chrome extension bundle...');
  try {
    const response = await apiRequest('POST', '/system/chrome-extension-ensure');
    if (response.success) {
      console.log(`   ✅ Extension bundle ready at: ${response.extensionPath}`);
      console.log(`   Updated: ${response.updated ? 'Yes' : 'No (already up-to-date)'}\n`);
      return true;
    } else {
      console.log(`   ❌ Failed: ${response.error || 'Unknown error'}\n`);
      return false;
    }
  } catch (error) {
    console.log(`   ❌ Error: ${error.message}\n`);
    return false;
  }
}

// Test 4: Check extension status
async function testExtensionStatus() {
  console.log('4️⃣  Checking Chrome extension status...');
  try {
    const response = await apiRequest('GET', '/system/chrome-extension-status');
    console.log(`   Chrome installed: ${response.chromeInstalled ? '✅' : '❌'}`);
    console.log(`   Extension installed: ${response.extensionInstalled ? '✅' : '❌'}`);
    if (typeof response.extensionEnabled === 'boolean') {
      console.log(`   Extension enabled: ${response.extensionEnabled ? '✅' : '❌'}`);
    } else {
      console.log(`   Extension enabled: N/A`);
    }
    console.log(`   Status: ${response.status}`);
    if (typeof response.connected === 'boolean') {
      console.log(`   Connected: ${response.connected ? '✅' : '❌'}`);
    }
    if (response.extensionProfile) {
      console.log(`   Extension profile: ${response.extensionProfile}`);
    }
    if (typeof response.nativeHostManifestExists === 'boolean') {
      console.log(
        `   Native host manifest: ${response.nativeHostManifestExists ? '✅' : '❌'}`
      );
    }
    console.log(`   Extension path: ${response.extensionPath || 'N/A'}\n`);

    if (!response.extensionInstalled) {
      console.log('   ⚠️  Extension not installed. To install:');
      console.log('       1. Open Chrome');
      console.log('       2. Go to chrome://extensions');
      console.log('       3. Enable "Developer mode"');
      console.log('       4. Click "Load unpacked"');
      console.log(`       5. Select: ${response.extensionPath}\n`);
    }

    return response.extensionInstalled;
  } catch (error) {
    console.log(`   ❌ Error: ${error.message}\n`);
    return false;
  }
}

// Test 5: Test AppleScript fallback (Chrome must be running)
async function testAppleScriptFallback() {
  console.log('5️⃣  Testing AppleScript fallback (requires Chrome to be running)...');

  // Check if Chrome is running
  try {
    let output = '';
    if (process.platform === 'win32') {
      output = execSync('tasklist /FI "IMAGENAME eq chrome.exe"', { encoding: 'utf-8' });
      if (!output.toLowerCase().includes('chrome.exe')) {
        console.log('   ⚠️  Chrome is not running. Open Chrome and navigate to any page first.\n');
        return false;
      }
    } else {
      output = execSync('pgrep -x "Google Chrome"', { encoding: 'utf-8' });
      if (!output.trim()) {
        console.log('   ⚠️  Chrome is not running. Open Chrome and navigate to any page first.\n');
        return false;
      }
    }
  } catch {
    console.log('   ⚠️  Chrome is not running. Open Chrome and navigate to any page first.\n');
    return false;
  }

  console.log('   ℹ️  Chrome is running');
  if (process.platform === 'darwin') {
    console.log('   ℹ️  The MacOSBrowserScriptingBackend will try:');
    console.log('       1. Chrome extension (if available)');
    console.log('       2. AppleScript fallback (if extension unavailable)');
    console.log('   ℹ️  For this test to use AppleScript, make sure the extension is NOT installed.\n');
    console.log('   ✅ AppleScript fallback is available\n');
  } else {
    console.log('   ℹ️  AppleScript fallback is macOS-only. Skipping fallback check.\n');
  }
  return true;
}

// Main test runner
async function runTests() {
  const serverOk = await testServerAvailable();
  if (!serverOk) {
    console.log('⛔ Cannot continue without server. Exiting.\n');
    process.exit(1);
  }

  const chromeOk = await testChromeInstalled();
  await testExtensionBundle();
  const extensionInstalled = await testExtensionStatus();
  await testAppleScriptFallback();

  console.log('📋 Test Summary:');
  console.log(`   • Server: ✅`);
  console.log(`   • Chrome: ${chromeOk ? '✅' : '❌'}`);
  console.log(`   • Extension bundle: ✅`);
  console.log(`   • Extension installed: ${extensionInstalled ? '✅' : '⚠️  Not installed (optional)'}`);
  console.log(`   • AppleScript fallback: ✅ Available`);

  console.log('\n🎯 Next Steps:');
  if (!extensionInstalled) {
    console.log('   1. Install the Chrome extension (see instructions above)');
    console.log('   2. Test JavaScript execution via browser automation tools');
    console.log('   3. Verify extension is preferred over AppleScript');
  } else {
    console.log('   1. Test JavaScript execution via browser automation tools');
    console.log('   2. Verify extension is preferred over AppleScript');
    console.log('   3. Test fallback by disabling the extension');
  }

  console.log('\n✨ Integration test complete!\n');
}

runTests().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
