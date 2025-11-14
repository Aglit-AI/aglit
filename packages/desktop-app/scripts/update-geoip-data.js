#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = process.env.AGLIT_GEOIP_DATA_DIR || path.join(os.homedir(), '.aglit-ai', 'geoip');
const MODULE_DATA_DIR = path.join(path.dirname(require.resolve('geoip-lite/package.json')), 'data');

function ensureDataDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    console.error('[geoip:update] Failed to create data directory %s:', dir, error);
    process.exit(1);
  }
}

function copyBundledData() {
  const files = fs.readdirSync(MODULE_DATA_DIR);
  for (const file of files) {
    const src = path.join(MODULE_DATA_DIR, file);
    const dest = path.join(DATA_DIR, file);
    fs.copyFileSync(src, dest);
  }
}

function run() {
  ensureDataDir(DATA_DIR);
  copyBundledData();
  console.log('[geoip:update] Copied geoip-lite datasets to %s', DATA_DIR);
}

run();
