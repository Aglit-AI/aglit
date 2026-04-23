#!/usr/bin/env node
/**
 * postdeploy runs after `pnpm run deploy`.
 *
 * A deploy can succeed (release + upload) even if a local dev rebuild fails.
 * On Windows, electron-rebuild can intermittently fail with EPERM due to AV scans.
 * Treat postdeploy as best-effort so deploy doesn't look "failed" after publishing.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const PROJECT_ROOT = path.join(__dirname, '..');
const REPO_ROOT = path.join(PROJECT_ROOT, '..', '..');

function canWriteWithinDir(baseDir) {
  const probeDir = path.join(
    baseDir,
    `.deploy-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
  try {
    fs.mkdirSync(probeDir, { recursive: true });
    fs.rmSync(probeDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function resolveDeployWorkspaceDir() {
  const override = (process.env.AGLIT_DEPLOY_WORK_DIR || '').trim();
  if (override) {
    const resolvedOverride = path.isAbsolute(override)
      ? override
      : path.resolve(REPO_ROOT, override);
    if (!canWriteWithinDir(resolvedOverride)) {
      throw new Error(
        `AGLIT_DEPLOY_WORK_DIR is not writable: ${resolvedOverride}. Set it to a writable path.`
      );
    }
    return resolvedOverride;
  }

  return canWriteWithinDir(REPO_ROOT) ? REPO_ROOT : PROJECT_ROOT;
}

const DEPLOY_WORKSPACE_DIR = resolveDeployWorkspaceDir();
const SKIP_POSTDEPLOY_MARKER_PATH = path.join(
  DEPLOY_WORKSPACE_DIR,
  '.deploy-state',
  'skip-postdeploy.json'
);

function shouldSkipPostdeploy() {
  if ((process.env.AGLIT_SKIP_POSTDEPLOY || '').trim() === '1') {
    return true;
  }
  return fs.existsSync(SKIP_POSTDEPLOY_MARKER_PATH);
}

function consumeSkipMarker() {
  try {
    fs.rmSync(SKIP_POSTDEPLOY_MARKER_PATH, { force: true });
  } catch {}
}

function main() {
  if (shouldSkipPostdeploy()) {
    consumeSkipMarker();
    console.log('[postdeploy] Skipping native rebuild for runtime-only deploy.');
    return;
  }

  console.log('[postdeploy] Rebuilding native modules for local development (best-effort)...');

  const res = spawnSync('node', ['scripts/rebuild-native.js'], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });

  if ((res.status ?? 1) !== 0) {
    console.warn('[postdeploy] WARNING: Native rebuild failed; continuing anyway.');
    process.exit(0);
  }
}

main();
