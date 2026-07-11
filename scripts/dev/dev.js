#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function getManagedVmSettingsPath(env = process.env, homeDir = os.homedir()) {
  return (
    env.AGLIT_MANAGED_VM_SETTINGS_PATH ||
    path.join(homeDir, 'Library', 'Application Support', 'Aglit AI', 'system-settings.json')
  );
}

function isManagedMacVm({ platform = process.platform, env = process.env, homeDir } = {}) {
  if (platform !== 'darwin') {
    return false;
  }

  try {
    const settingsPath = getManagedVmSettingsPath(env, homeDir);
    const payload = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return payload?.settings?.runInVirtualMachine === true;
  } catch {
    return false;
  }
}

function getLeanVmArgs(env = process.env) {
  return (env.AGLIT_LEAN_VM_ARGS || '')
    .split(/\s+/)
    .map(arg => arg.trim())
    .filter(arg => arg && arg !== '--stop-managed-app');
}

function selectDevCommands({ platform = process.platform, env = process.env, homeDir } = {}) {
  const isWin = platform === 'win32';
  const startup = {
    command: isWin ? 'node' : 'sh',
    args: [
      isWin
        ? path.join('scripts', 'dev', 'dev-windows-terminal.js')
        : path.join('scripts', 'dev', 'dev-tmux.sh'),
    ],
  };
  const shouldRunLeanVm =
    env.AGLIT_DEV_LEAN_VM_PREFLIGHT === '1' &&
    env.AGLIT_SKIP_LEAN_VM !== '1' &&
    env.AGLIT_LEAN_VM_PREFLIGHT_DONE !== '1' &&
    isManagedMacVm({ platform, env, homeDir });

  return {
    preflight: shouldRunLeanVm
      ? {
          command: 'bash',
          args: [path.join(root, 'scripts', 'dev', 'lean-vm.sh'), ...getLeanVmArgs(env)],
        }
      : null,
    startup,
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

  if (selection.preflight) {
    console.log('[dev] Running lean cleanup in the managed macOS VM before local dev startup.');
    const result = spawnSync(selection.preflight.command, selection.preflight.args, {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
    });
    if (result.error) {
      console.warn(`[dev] Lean VM preflight could not start: ${result.error.message}`);
    } else if (typeof result.status === 'number' && result.status !== 0) {
      console.warn(`[dev] Lean VM preflight exited with ${result.status}; continuing dev startup.`);
    }
  }

  // Prevent the legacy tmux guard from running a second or non-opted-in preflight.
  process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';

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

  const child = spawn(selection.startup.command, selection.startup.args, {
    cwd: root,
    stdio: 'inherit',
    shell: isWin,
  });

  child.on('exit', code => {
    process.exit(code ?? 1);
  });
}

module.exports = {
  getLeanVmArgs,
  getManagedVmSettingsPath,
  isManagedMacVm,
  selectDevCommands,
};

if (require.main === module) {
  main();
}
