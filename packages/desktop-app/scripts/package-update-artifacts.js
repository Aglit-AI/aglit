#!/usr/bin/env node

/**
 * Build Windows installers + update artifacts without creating a GitHub release.
 * Intended for validating differential update artifacts locally.
 *
 * Usage:
 *   node scripts/package-update-artifacts.js
 *   AGLIT_RELEASE_DIR=../../release-test-win node scripts/package-update-artifacts.js
 */

const path = require('node:path');
const { packageInstallers } = require('./deploy');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const defaultReleaseDir = path.join(repoRoot, 'release-test-win');

if (!process.env.AGLIT_RELEASE_DIR) {
  process.env.AGLIT_RELEASE_DIR = defaultReleaseDir;
}

const noSign = process.env.AGLIT_FORCE_WIN_SIGN !== '1';
packageInstallers({ noSign });
