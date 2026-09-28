#!/usr/bin/env node
/**
 * Robust native rebuild for local development.
 *
 * This runs electron-rebuild against the Electron version used by this workspace,
 * with retries for transient Windows EPERM/unlink errors (often caused by AV scans).
 *
 * Note: This script is for local dev convenience only; deploy packaging is handled
 * separately by electron-builder hooks.
 */

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '..');

function getElectronVersion() {
  try {
    const pkgPath = require.resolve('electron/package.json', { paths: [PROJECT_ROOT] });
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version;
  } catch {
    return null;
  }
}

function getElectronPrebuiltDir() {
  try {
    const pkgPath = require.resolve('electron/package.json', { paths: [PROJECT_ROOT] });
    // electron-rebuild expects the module dir (the folder that contains package.json).
    return path.dirname(pkgPath);
  } catch {
    return null;
  }
}

function repoRoot() {
  return path.resolve(PROJECT_ROOT, '..', '..');
}

function electronRebuildBin() {
  const binName = process.platform === 'win32' ? 'electron-rebuild.cmd' : 'electron-rebuild';
  const rootBin = path.join(repoRoot(), 'node_modules', '.bin', binName);
  if (fs.existsSync(rootBin)) {
    return rootBin;
  }
  return binName;
}

function pnpmBin() {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

function sleep(ms) {
  const end = Date.now() + ms;
  // Simple sync sleep to keep this dependency-free.
  while (Date.now() < end) {
    // busy wait
  }
}

function runCapture({ cwd, command, args, env }) {
  const res = spawnSync(command, args, {
    cwd,
    env: env || process.env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  return {
    status: res.status ?? 1,
    error: res.error || null,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

function tail(text, maxChars) {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

function main() {
  const electronVersion = getElectronVersion();
  if (!electronVersion) {
    console.error('[rebuild-native] ERROR: Could not resolve Electron version.');
    process.exit(1);
  }
  const electronPrebuiltDir = getElectronPrebuiltDir();
  if (!electronPrebuiltDir) {
    console.error('[rebuild-native] ERROR: Could not resolve Electron prebuilt dir.');
    process.exit(1);
  }

  // electron-rebuild expects the project directory (it will locate node_modules + package.json beneath).
  const moduleDir = PROJECT_ROOT;
  // Rebuild Electron-sensitive native modules here and validate sharp separately below.
  // Sharp ships prebuilt platform packages and must not be rebuilt against Electron.
  // node-pty 1.1+ and better-sqlite3 13+ ship N-API prebuilds. Rebuilding every
  // package named node-pty also finds Gemini CLI's optional legacy 1.0 copy,
  // which cannot compile against Electron 43's V8 headers. Keep supported
  // prebuilds and rebuild only ABI-bound addons. Gemini's keytar must target
  // Electron's ABI. OpenSheetMusicDisplay's optional headless-gl binding is
  // absent from the Windows release and does not link against Electron 43 there.
  // Keep the Windows rebuild focused on addons that ship in that release.
  const whichModules =
    process.platform === 'win32'
      ? '@github/keytar,@hurdlegroup/robotjs'
      : '@github/keytar,@hurdlegroup/robotjs,gl';

  console.log(`[rebuild-native] Electron version: ${electronVersion}`);
  console.log(`[rebuild-native] Module dir: ${moduleDir}`);
  console.log(`[rebuild-native] Modules: ${whichModules}`);

  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    console.log(`[rebuild-native] electron-rebuild attempt ${attempt}/${maxAttempts}...`);

    const res = runCapture({
      cwd: PROJECT_ROOT,
      // On Windows, electron-rebuild is a .cmd launcher. Passing it as an
      // argument to node with shell=true splits "C:\Program Files\nodejs" and
      // fails before the rebuild starts.
      command: electronRebuildBin(),
      args: [
        '--force',
        '--sequential',
        '--version',
        electronVersion,
        '--electron-prebuilt-dir',
        electronPrebuiltDir,
        '--module-dir',
        moduleDir,
        '--types',
        'prod,optional',
        '--only',
        whichModules,
      ],
      env: process.env,
    });

    if (res.status === 0) {
      // Print nothing extra; keep logs readable.
      break;
    }

    const combined = `${res.stdout}\n${res.stderr}`;
    const last = tail(combined, 12_000);
    const looksLikeEperm =
      /\bEPERM\b/i.test(last) ||
      /operation not permitted, unlink/i.test(last) ||
      /libvips-cpp\.dll/i.test(last);

    if (!looksLikeEperm || attempt === maxAttempts) {
      console.error('[rebuild-native] electron-rebuild failed.');
      if (res.error) {
        console.error(`[rebuild-native] spawn error: ${res.error.message}`);
      }
      console.error(last);
      process.exit(res.status || 1);
    }

    // Transient file lock (often AV or indexing). Backoff and retry.
    const delayMs = 500 * attempt * attempt;
    console.warn(`[rebuild-native] Detected EPERM-style failure; retrying after ${delayMs}ms...`);
    sleep(delayMs);
  }

  // 2) Ensure sharp deps are sane AFTER rebuild.
  // Running this before electron-rebuild can transiently lock the sharp .node file on Windows.
  {
    const r = spawnSync(pnpmBin(), ['run', 'install:sharp'], {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
      env: process.env,
      shell: process.platform === 'win32',
    });
    if ((r.status ?? 1) !== 0) {
      process.exit(r.status ?? 1);
    }
  }

  // 3) node-pty debug symlink fix (dev-only convenience).
  {
    const r = spawnSync('node', ['scripts/fix-node-pty-debug.js'], {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
      env: process.env,
      shell: false,
    });
    if ((r.status ?? 1) !== 0) {
      process.exit(r.status ?? 1);
    }
  }
}

main();
