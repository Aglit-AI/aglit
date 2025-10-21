#!/usr/bin/env node
/**
 * Copy runtime assets that the compiled API expects to find.
 * Currently this ensures the EventKit Python bridge is available in dist builds.
 */

const fs = require('fs');
const path = require('path');

const apiRoot = path.resolve(__dirname, '..');
const assets = [
  {
    source: path.resolve(__dirname, 'eventkit_calendar.py'),
    targets: [
      path.resolve(apiRoot, 'dist', 'services', 'scripts', 'eventkit_calendar.py'),
      path.resolve(apiRoot, 'dist', 'scripts', 'eventkit_calendar.py'),
    ],
    chmod: 0o755,
  },
];

for (const asset of assets) {
  if (!fs.existsSync(asset.source)) {
    console.warn(`[copy-runtime-assets] Source asset not found at ${asset.source}`);
    continue;
  }

  for (const target of asset.targets) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(asset.source, target);
      if (asset.chmod) {
        fs.chmodSync(target, asset.chmod);
      }
      console.log(`[copy-runtime-assets] Copied ${path.basename(asset.source)} -> ${target}`);
    } catch (error) {
      console.warn(`[copy-runtime-assets] Failed to copy ${asset.source} to ${target}:`, error);
    }
  }
}
