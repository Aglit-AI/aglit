#!/usr/bin/env node
/**
 * Copy runtime assets that the compiled API expects to find.
 * Currently this ensures the EventKit Python bridge is available in dist builds.
 */

const fs = require('fs');
const path = require('path');

const apiRoot = path.resolve(__dirname, '..');
const sourceScript = path.resolve(__dirname, 'eventkit_calendar.py');

if (!fs.existsSync(sourceScript)) {
  console.warn(`[copy-runtime-assets] Source script not found at ${sourceScript}`);
  process.exit(0);
}

const targets = [
  path.resolve(apiRoot, 'dist', 'services', 'scripts', 'eventkit_calendar.py'),
  path.resolve(apiRoot, 'dist', 'scripts', 'eventkit_calendar.py'),
];

for (const target of targets) {
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(sourceScript, target);
    fs.chmodSync(target, 0o755);
    console.log(`[copy-runtime-assets] Copied eventkit_calendar.py -> ${target}`);
  } catch (error) {
    console.warn(`[copy-runtime-assets] Failed to copy to ${target}:`, error);
  }
}

