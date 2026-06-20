#!/usr/bin/env node

/**
 * Compatibility wrapper.
 *
 * The host iPhone bridge installer is desktop-app runtime infrastructure. Keep
 * this file only so older mobile-app commands forward to the desktop-owned
 * installer.
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const target = path.resolve(
  __dirname,
  '..',
  '..',
  'desktop-app',
  'scripts',
  'iphone',
  'install-host-ios-device-bridge.js'
);
const result = spawnSync(process.execPath, [target, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
});

process.exit(typeof result.status === 'number' ? result.status : 1);
