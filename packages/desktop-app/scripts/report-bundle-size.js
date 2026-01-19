#!/usr/bin/env node

/**
 * Reports bundle size for the packaged app and optionally fails when oversized.
 * Intended to run from the afterPack hook.
 */

const fs = require('fs');
const path = require('path');

const MB = 1024 * 1024;
// Increased from 1500 to accommodate Python venvs (whisper, etc.)
const DEFAULT_FAIL_THRESHOLD_MB = Number(process.env.AGLIT_BUNDLE_FAIL_MB || 2500);

function formatMB(bytes) {
  return `${(bytes / MB).toFixed(1)} MB`;
}

function dirSize(targetPath) {
  let total = 0;
  if (!fs.existsSync(targetPath)) {
    return 0;
  }
  const entries = fs.readdirSync(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(targetPath, entry.name);
    const stat = fs.statSync(full);
    if (entry.isDirectory()) {
      total += dirSize(full);
    } else {
      total += stat.size;
    }
  }
  return total;
}

function reportBundleSize({ appOutDir, productFilename }) {
  const appPath = path.join(appOutDir, `${productFilename}.app`);
  const resourcesPath = path.join(appPath, 'Contents', 'Resources');
  const asarPath = path.join(resourcesPath, 'app.asar');
  const unpackedPath = path.join(resourcesPath, 'app.asar.unpacked');

  const asarSize = fs.existsSync(asarPath) ? fs.statSync(asarPath).size : 0;
  const unpackedSize = dirSize(unpackedPath);
  const total = asarSize + unpackedSize;

  console.log(
    `📦 Bundle size: app.asar=${formatMB(asarSize)}, app.asar.unpacked=${formatMB(
      unpackedSize
    )}, total=${formatMB(total)}`
  );

  if (DEFAULT_FAIL_THRESHOLD_MB > 0 && total / MB > DEFAULT_FAIL_THRESHOLD_MB) {
    throw new Error(
      `Packaged app exceeds threshold (${formatMB(total)} > ${DEFAULT_FAIL_THRESHOLD_MB} MB). ` +
        `Adjust dependencies/asarUnpack or raise AGLIT_BUNDLE_FAIL_MB to proceed.`
    );
  }
}

module.exports = { reportBundleSize };
