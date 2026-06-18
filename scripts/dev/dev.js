#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const isWin = process.platform === 'win32';

const command = isWin ? 'node' : 'sh';
const args = isWin
  ? [path.join('scripts', 'dev', 'dev-windows-terminal.js')]
  : [path.join('scripts', 'dev', 'dev-tmux.sh')];

process.env.AGLIT_SKIP_GCP_SETUP = process.env.AGLIT_SKIP_GCP_SETUP || '1';
process.env.AGLIT_SKIP_GCP_CHECK = process.env.AGLIT_SKIP_GCP_CHECK || '1';

const shouldSetupGcp = process.env.AGLIT_SKIP_GCP_SETUP !== '1';
const shouldPullEnv =
  process.env.AGLIT_SKIP_GCP_CHECK !== '1' && process.env.AGLIT_SKIP_GCP_PULL !== '1';

spawnSync(process.execPath, ['scripts/dev/run-lean-vm-preflight.js'], {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});
process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';

// On macOS/Linux, dev-tmux handles GCP preflight before tmux starts.
if (isWin) {
  if (shouldSetupGcp) {
    spawnSync('node', ['scripts/install/ensure-gcloud.js'], {
      cwd: root,
      stdio: 'inherit',
      shell: isWin,
    });
  }

  // Avoid overwriting local env edits on startup. Check only; resolve manually or via git hook.
  if (shouldPullEnv) {
    spawnSync('node', ['scripts/dev/env-manager.js', 'check', 'dev'], {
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
