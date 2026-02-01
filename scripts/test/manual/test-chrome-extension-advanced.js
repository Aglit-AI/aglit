#!/usr/bin/env node
/**
 * Advanced Chrome extension test
 * Launches Chrome with the extension loaded and tests basic functionality
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const USER_DATA_PATH = path.join(
  process.env.HOME,
  'Library',
  'Application Support',
  'Aglit AI (Dev)'
);
const EXTENSION_PATH = path.join(USER_DATA_PATH, 'chrome-extension');
const CHROME_BINARY = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

console.log('🚀 Launching Chrome with Aglit AI extension...\n');

if (!fs.existsSync(EXTENSION_PATH)) {
  console.error('❌ Extension not found at:', EXTENSION_PATH);
  console.log('   Run scripts/test/manual/test-chrome-extension-integration.js first to set up the extension.');
  process.exit(1);
}

if (!fs.existsSync(CHROME_BINARY)) {
  console.error('❌ Chrome binary not found at:', CHROME_BINARY);
  process.exit(1);
}

// Create a temporary user data directory for testing to avoid conflicts with main Chrome profile
const testUserDataDir = path.join(USER_DATA_PATH, 'chrome-test-profile');
if (!fs.existsSync(testUserDataDir)) {
  fs.mkdirSync(testUserDataDir, { recursive: true });
}

console.log('📁 Extension path:', EXTENSION_PATH);
console.log('📁 Test profile:', testUserDataDir);
console.log('\n🌐 Launching Chrome with extension loaded...');

// Launch Chrome with the extension
const args = [
  `--load-extension=${EXTENSION_PATH}`,
  `--user-data-dir=${testUserDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  'https://www.google.com', // Start with a simple page
];

console.log('\n📝 Chrome arguments:');
args.forEach(arg => console.log('  ', arg));
console.log('\n');

const chrome = spawn(CHROME_BINARY, args, {
  stdio: 'inherit',
  detached: true,
});

chrome.on('error', (err) => {
  console.error('❌ Failed to launch Chrome:', err);
  process.exit(1);
});

chrome.on('exit', (code) => {
  console.log(`\n✅ Chrome exited with code ${code}`);
});

// Detach the Chrome process so it keeps running after this script exits
chrome.unref();

console.log('✅ Chrome launched successfully!');
console.log('\n📋 Testing checklist:');
console.log('   1. Check if the extension icon appears in the toolbar');
console.log('   2. Click the extension icon to open the popup');
console.log('   3. Click "Attach Debugger" button');
console.log('   4. Try executing JavaScript:');
console.log('      - Enter: document.title');
console.log('      - Click "Run JS (scripting)" or "Run JS (debugger)"');
console.log('      - Check if the page title appears in the output');
console.log('   5. Try fetching network logs');
console.log('   6. Open DevTools (F12) and check console for any extension errors');
console.log('\n💡 Tip: Open chrome://extensions in another tab to see extension details');
console.log('\n⏹️  Close this terminal or press Ctrl+C to stop (Chrome will keep running)');

// Give the script a moment to display the message before exiting
setTimeout(() => {
  console.log('\n✅ Test setup complete. Chrome is running with the extension loaded.');
  console.log('   You can now close this terminal - Chrome will continue running.\n');
  process.exit(0);
}, 2000);
