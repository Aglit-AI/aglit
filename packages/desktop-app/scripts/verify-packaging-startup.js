#!/usr/bin/env node

/**
 * Verification script to ensure packaged app launches without errors
 * Used by pre-commit hook to catch packaging issues early
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const APP_PATH = path.join(__dirname, '../../../release/mac-arm64/Aglit AI.app');
const OPEN_CMD = '/usr/bin/open'; // Avoid node_modules open CLI shadowing macOS binary

const STARTUP_TIMEOUT = 5000; // Wait 5 seconds to verify startup
const CHECK_INTERVAL = 500; // Check every 500ms

async function verifyPackagedApp() {
  console.log('\n🔍 Verifying packaged app startup...');

  if (process.env.AGLIT_ALLOW_PHYSICAL_APP_START !== '1') {
    console.error('❌ Refusing to launch the packaged app on the physical Mac host.');
    console.error('   Managed desktop validation must run inside the managed guest VM.');
    console.error(
      '   Set AGLIT_ALLOW_PHYSICAL_APP_START=1 only for an explicit local packaging smoke test.'
    );
    process.exit(1);
  }

  // Check if app exists
  if (!fs.existsSync(APP_PATH)) {
    console.error('❌ Packaged app not found. Run: pnpm run package:test:fast');
    console.error(`   Expected at: ${APP_PATH}`);
    process.exit(1);
  }

  // Launch the app
  console.log('🚀 Launching app...');
  const appProcess = spawn(OPEN_CMD, ['-W', '-a', APP_PATH], {
    detached: true,
    stdio: 'ignore',
  });

  // Give the app time to start
  await new Promise(resolve => setTimeout(resolve, 1000));

  // Get the app's process ID
  let appPid;
  try {
    const result = execSync(
      `ps aux | grep "Aglit AI.app/Contents/MacOS" | grep -v grep | awk '{print $2}'`,
      { encoding: 'utf8' }
    );
    appPid = parseInt(result.trim().split('\n')[0]);
  } catch (error) {
    console.error('❌ Failed to find app process');
    process.exit(1);
  }

  if (!appPid) {
    console.error('❌ App failed to start');
    process.exit(1);
  }

  console.log(`✓ App launched (PID: ${appPid})`);

  // Monitor the app for crashes
  let elapsed = 0;
  const checkInterval = setInterval(() => {
    try {
      // Check if process is still running
      process.kill(appPid, 0);
      elapsed += CHECK_INTERVAL;

      if (elapsed >= STARTUP_TIMEOUT) {
        clearInterval(checkInterval);
        console.log(`✅ App running successfully for ${STARTUP_TIMEOUT}ms`);

        // Kill the app
        try {
          execSync(`kill ${appPid}`);
          console.log('✓ App closed');
        } catch (killError) {
          // App may have already closed
        }

        console.log('✅ Packaging verification passed!\n');
        process.exit(0);
      }
    } catch (error) {
      clearInterval(checkInterval);
      console.error(`❌ App crashed after ${elapsed}ms`);
      console.error('   Check Console.app for crash logs');
      process.exit(1);
    }
  }, CHECK_INTERVAL);

  // Cleanup on script termination
  process.on('SIGINT', () => {
    clearInterval(checkInterval);
    try {
      execSync(`kill ${appPid}`);
    } catch (error) {
      // Ignore
    }
    process.exit(1);
  });
}

verifyPackagedApp().catch(error => {
  console.error('❌ Verification failed:', error.message);
  process.exit(1);
});
