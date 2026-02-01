#!/usr/bin/env node

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PROJECT_ID = process.env.GCP_PROJECT_ID || 'peak-tide-473203-f4';
const SKIP_INSTALL = process.env.AGLIT_SKIP_GCP_INSTALL === '1';
const SKIP_AUTH = process.env.AGLIT_SKIP_GCP_AUTH === '1';
const SKIP_CONFIG = process.env.AGLIT_SKIP_GCP_CONFIG === '1';

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function commandExists(command) {
  const probe = spawnSync(isWin ? 'where' : 'command', isWin ? [command] : ['-v', command], {
    stdio: 'ignore',
    shell: true,
  });
  return probe.status === 0;
}

function findGcloudBin() {
  const locations = [
    path.join(os.homedir(), 'google-cloud-sdk/bin/gcloud'),
    '/opt/homebrew/share/google-cloud-sdk/bin/gcloud',
    '/usr/local/google-cloud-sdk/bin/gcloud',
  ];

  for (const loc of locations) {
    if (fs.existsSync(loc)) {
      return loc;
    }
  }

  if (commandExists('gcloud')) {
    return 'gcloud';
  }

  return null;
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: isWin });
  return result.status === 0;
}

function runCapture(command, args) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin,
  });
}

function isReauthRequired(result) {
  const output = `${result.stdout || ''}\n${result.stderr || ''}`.toLowerCase();
  return (
    output.includes('reauthentication required') ||
    output.includes('please enter your password') ||
    output.includes('invalid_grant') ||
    output.includes('invalid_rapt') ||
    output.includes('prompt=login')
  );
}

function installGcloud() {
  if (SKIP_INSTALL) {
    return false;
  }

  if (isMac) {
    if (!commandExists('brew')) {
      console.warn('[gcloud] Homebrew not found. Install Google Cloud SDK manually.');
      return false;
    }

    console.log('[gcloud] Installing Google Cloud SDK via Homebrew...');
    if (run('brew', ['install', '--cask', 'google-cloud-sdk'])) {
      return true;
    }

    console.warn('[gcloud] Failed to install via cask. Retrying with formula...');
    return run('brew', ['install', 'google-cloud-sdk']);
  }

  if (isWin) {
    if (!commandExists('winget')) {
      console.warn('[gcloud] winget not found. Install Google Cloud SDK manually.');
      return false;
    }

    console.log('[gcloud] Installing Google Cloud SDK via winget...');
    return run('winget', ['install', '--id', 'Google.CloudSDK', '-e']);
  }

  console.warn('[gcloud] Automatic install is not configured for this OS.');
  console.warn('[gcloud] Install manually: https://cloud.google.com/sdk/docs/install');
  return false;
}

function ensureZshPath() {
  const zshrcPath = path.join(os.homedir(), '.zshrc');
  const markerStart = '# >>> gcloud sdk >>>';
  const markerEnd = '# <<< gcloud sdk <<<';
  const snippet = [
    '',
    markerStart,
    '# Google Cloud SDK',
    'if [ -f "$HOME/google-cloud-sdk/path.zsh.inc" ]; then',
    '  . "$HOME/google-cloud-sdk/path.zsh.inc"',
    'elif [ -f "/opt/homebrew/share/google-cloud-sdk/path.zsh.inc" ]; then',
    '  . "/opt/homebrew/share/google-cloud-sdk/path.zsh.inc"',
    'fi',
    markerEnd,
    '',
  ].join('\n');

  let existing = '';
  try {
    if (fs.existsSync(zshrcPath)) {
      existing = fs.readFileSync(zshrcPath, 'utf8');
    }
  } catch {
    return;
  }

  if (
    existing.includes(markerStart) ||
    existing.includes('google-cloud-sdk/path.zsh.inc') ||
    existing.includes('/opt/homebrew/share/google-cloud-sdk/path.zsh.inc')
  ) {
    return;
  }

  try {
    fs.appendFileSync(zshrcPath, snippet);
    console.log('[gcloud] Added Google Cloud SDK to ~/.zshrc PATH.');
  } catch {
    // Non-fatal; user may not have write permissions.
  }
}

function ensureAuth(gcloudBin) {
  if (SKIP_AUTH) {
    return;
  }

  const authCheck = runCapture(
    gcloudBin,
    ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'],
  );

  const activeAccount = authCheck.status === 0 ? authCheck.stdout.trim() : '';
  if (activeAccount) {
    const tokenCheck = runCapture(gcloudBin, ['auth', 'print-access-token']);
    if (tokenCheck.status === 0 && tokenCheck.stdout.trim()) {
      return;
    }

    if (!process.stdout.isTTY) {
      console.warn('[gcloud] Unable to refresh auth token without a TTY.');
      console.warn('[gcloud] Run: gcloud auth login');
      return;
    }

    if (isReauthRequired(tokenCheck)) {
      console.log('[gcloud] Reauthentication required. Launching login...');
    } else {
      console.log('[gcloud] Auth token missing or expired. Launching login...');
    }

    run(gcloudBin, ['auth', 'login', '--brief']);
    return;
  }

  if (!process.stdout.isTTY) {
    console.warn('[gcloud] No active auth session and no TTY available.');
    console.warn('[gcloud] Run: gcloud auth login');
    return;
  }

  console.log('[gcloud] Authenticating with Google Cloud (gcloud auth login)...');
  run(gcloudBin, ['auth', 'login', '--brief']);
}

function ensureProjectConfig(gcloudBin) {
  if (SKIP_CONFIG) {
    return;
  }

  console.log(`[gcloud] Setting project to ${PROJECT_ID}...`);
  const result = runCapture(gcloudBin, ['config', 'set', 'project', PROJECT_ID]);
  if (result.status === 0) {
    return;
  }

  if (!isReauthRequired(result)) {
    process.stderr.write(result.stderr || '');
    return;
  }

  if (SKIP_AUTH) {
    console.warn('[gcloud] Reauthentication required. Run: gcloud auth login');
    return;
  }

  if (!process.stdout.isTTY) {
    console.warn('[gcloud] Reauthentication required but no TTY available.');
    console.warn('[gcloud] Run: gcloud auth login');
    return;
  }

  console.log('[gcloud] Reauthentication required. Launching login...');
  run(gcloudBin, ['auth', 'login', '--brief']);
  run(gcloudBin, ['config', 'set', 'project', PROJECT_ID]);
}

function main() {
  let gcloudBin = findGcloudBin();

  if (!gcloudBin) {
    console.log('[gcloud] Google Cloud SDK not found.');
    if (installGcloud()) {
      gcloudBin = findGcloudBin();
    }
  }

  if (!gcloudBin) {
    console.warn('[gcloud] Google Cloud SDK unavailable. Skipping GCP setup.');
    return;
  }

  if (!isWin) {
    ensureZshPath();
  }

  ensureAuth(gcloudBin);
  ensureProjectConfig(gcloudBin);
}

main();
