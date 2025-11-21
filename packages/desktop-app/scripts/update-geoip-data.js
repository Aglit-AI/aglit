#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_DATA_DIR = path.join(os.homedir(), '.aglit-ai', 'geoip');
const FALLBACK_DATA_DIR = path.join(process.cwd(), '.cache', 'geoip-lite');
const DATA_DIR = process.env.AGLIT_GEOIP_DATA_DIR || DEFAULT_DATA_DIR;
const MODULE_DATA_DIR = path.join(path.dirname(require.resolve('geoip-lite/package.json')), 'data');

function ensureDataDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    console.error('[geoip:update] Failed to create data directory %s:', dir, error);
    process.exit(1);
  }
}

function isWritable(dir) {
  try {
    const testPath = path.join(dir, '.write-test');
    fs.writeFileSync(testPath, 'ok');
    fs.rmSync(testPath);
    return true;
  } catch {
    return false;
  }
}

function copyBundledData(targetDir) {
  const files = fs.readdirSync(MODULE_DATA_DIR);
  for (const file of files) {
    const src = path.join(MODULE_DATA_DIR, file);
    const dest = path.join(targetDir, file);
    fs.copyFileSync(src, dest);
  }
}

function run() {
  ensureDataDir(DATA_DIR);

  let targetDir = DATA_DIR;
  if (!isWritable(DATA_DIR)) {
    console.warn(
      '[geoip:update] %s is not writable. Falling back to %s',
      DATA_DIR,
      FALLBACK_DATA_DIR
    );
    targetDir = FALLBACK_DATA_DIR;
    ensureDataDir(targetDir);
  }

  copyBundledData(targetDir);
  console.log('[geoip:update] Copied geoip-lite datasets to %s', targetDir);
}

run();
