#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function selectDevCommands({ platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  return {
    command: isWin ? 'node' : 'bash',
    args: [
      isWin
        ? path.join('scripts', 'dev', 'dev-windows-terminal.js')
        : path.join('scripts', 'dev', 'dev-tmux.sh'),
    ],
  };
}

function main() {
  const presetArgument = process.argv.find(argument => argument.startsWith('--preset='));
  if (presetArgument) {
    const presets = {
      lean: {
        AGLIT_DEV_LEAN: '1',
        AGLIT_SKIP_LEAN_VM: '1',
        AGLIT_DEV_WITH_PUBLIC_API: '0',
        AGLIT_DEV_WITH_WEB: '0',
        AGLIT_DEV_WITH_ELECTRON: '1',
        AGLIT_DEV_ELECTRON_ENABLED: '1',
        AGLIT_DEV_WITH_MOBILE: '0',
        AGLIT_DEV_WATCH_WORKSPACES: '0',
        AGLIT_DEV_WATCH_INTERFACES: '0',
        AGLIT_DEV_WATCH_PUBLIC_CHAT: '0',
        AGLIT_DEV_BUILD_NATIVE_HELPERS: '0',
        AGLIT_DEV_PARALLEL_HELPER_BUILDS: '0',
        AGLIT_DEV_BOOT_MOBILE_SIMULATOR: '0',
      },
      default: {
        AGLIT_DEV_WITH_PUBLIC_API: '1',
        AGLIT_DEV_WITH_WEB: '1',
        AGLIT_DEV_WITH_ELECTRON: '1',
        AGLIT_DEV_WITH_MOBILE: '0',
        AGLIT_DEV_BOOT_MOBILE_SIMULATOR: '0',
      },
      all: { AGLIT_DEV_WITH_PUBLIC_API: '1', AGLIT_DEV_WITH_MOBILE: '1' },
      web: {
        AGLIT_DEV_WITH_PUBLIC_API: '1',
        AGLIT_DEV_WITH_WEB: '1',
        AGLIT_DEV_WITH_MOBILE: '0',
        AGLIT_DEV_BOOT_MOBILE_SIMULATOR: '0',
      },
    };
    const preset = presetArgument.slice('--preset='.length);
    if (!Object.prototype.hasOwnProperty.call(presets, preset))
      throw new Error(`Unknown development preset: ${preset}`);
    Object.assign(process.env, presets[preset]);
  }
  // Mobile development uses the host-attached physical phone. Ignore stale shell
  // overrides that could enable simulator startup in an older child launcher.
  process.env.AGLIT_DEV_BOOT_MOBILE_SIMULATOR = '0';
  const selection = selectDevCommands();
  if (process.argv.includes('--print-command-selection')) {
    process.stdout.write(`${JSON.stringify({ ...selection, environment: Object.fromEntries(['AGLIT_DEV_LEAN', 'AGLIT_DEV_WITH_PUBLIC_API', 'AGLIT_DEV_WITH_WEB', 'AGLIT_DEV_WITH_ELECTRON', 'AGLIT_DEV_WITH_MOBILE', 'AGLIT_DEV_WATCH_WORKSPACES', 'AGLIT_DEV_WATCH_INTERFACES', 'AGLIT_DEV_WATCH_PUBLIC_CHAT', 'AGLIT_DEV_BUILD_NATIVE_HELPERS', 'AGLIT_DEV_BOOT_MOBILE_SIMULATOR'].map(name => [name, process.env[name]])) }, null, 2)}\n`);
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

  const child = spawn(isWin ? process.execPath : selection.command, selection.args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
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
