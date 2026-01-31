#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const isWin = process.platform === 'win32';

const command = isWin ? 'node' : 'sh';
const args = isWin ? [path.join('scripts', 'dev-windows-terminal.js')] : [path.join('scripts', 'dev-tmux.sh')];

const shouldSetupGcp = process.env.AGLIT_SKIP_GCP_SETUP !== '1';
const shouldPullEnv =
  process.env.AGLIT_SKIP_GCP_CHECK !== '1' && process.env.AGLIT_SKIP_GCP_PULL !== '1';

// On macOS/Linux, dev-tmux handles GCP preflight before tmux starts.
if (isWin) {
  if (shouldSetupGcp) {
    spawnSync('node', ['scripts/ensure-gcloud.js'], {
      cwd: root,
      stdio: 'inherit',
      shell: isWin,
    });
  }

  if (shouldPullEnv) {
    spawnSync('node', ['scripts/env-manager.js', 'download', 'dev'], {
      cwd: root,
      stdio: 'inherit',
      shell: isWin,
    });
  }
}

const child = spawn(command, args, {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
