#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function selectDevCommands({ platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  return {
    command: isWin ? 'node' : 'sh',
    args: [
      isWin
        ? path.join('scripts', 'dev', 'dev-windows-terminal.js')
        : path.join('scripts', 'dev', 'dev-tmux.sh'),
    ],
  };
}

function main() {
  const selection = selectDevCommands();
  if (process.argv.includes('--print-command-selection')) {
    process.stdout.write(`${JSON.stringify(selection, null, 2)}\n`);
    return;
  }

  const isWin = process.platform === 'win32';
  process.env.AGLIT_SKIP_GCP_SETUP = process.env.AGLIT_SKIP_GCP_SETUP || '1';
  process.env.AGLIT_SKIP_GCP_CHECK = process.env.AGLIT_SKIP_GCP_CHECK || '1';

  // On macOS/Linux, dev-tmux handles GCP preflight before tmux starts.
  if (isWin) {
    if (process.env.AGLIT_SKIP_GCP_SETUP !== '1') {
      spawnSync('node', ['scripts/install/ensure-gcloud.js'], {
        cwd: root,
        stdio: 'inherit',
        shell: true,
      });
    }

    // Avoid overwriting local env edits on startup. Check only; resolve manually or via git hook.
    if (process.env.AGLIT_SKIP_GCP_CHECK !== '1' && process.env.AGLIT_SKIP_GCP_PULL !== '1') {
      spawnSync('node', ['scripts/dev/env-manager.js', 'check', 'dev'], {
        cwd: root,
        stdio: 'inherit',
        shell: true,
      });
    }
  }

  const child = spawn(selection.command, selection.args, {
    cwd: root,
    stdio: 'inherit',
    shell: isWin,
  });

  child.on('exit', code => {
    process.exit(code ?? 1);
  });
}

module.exports = {
  selectDevCommands,
};

if (require.main === module) {
  main();
}
