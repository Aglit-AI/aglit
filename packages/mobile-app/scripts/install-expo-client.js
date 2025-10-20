#!/usr/bin/env node
/**
 * Ensures Expo Go is installed in the active iOS simulator so `expo start`
 * can open the app without timing out on `simctl openurl`.
 *
 * The install step only runs on macOS hosts. Failures are logged but ignored
 * so the dev command keeps running even if no simulator is available.
 */

const { spawnSync } = require('node:child_process');

const isMacOS = process.platform === 'darwin';
const shouldSkip = process.env.EXPO_SKIP_IOS_CLIENT === '1';

if (!isMacOS || shouldSkip) {
  // Nothing to do on non-macOS platforms or when explicitly skipped.
  return;
}

const result = spawnSync('npx', ['expo', 'client:install:ios'], {
  stdio: 'inherit',
  shell: true,
});

if (result.status !== 0) {
  console.warn(
    '[mobile-app] expo client:install:ios did not complete successfully. You may need to install Expo Go manually.'
  );
}
