#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function selectDevCommands({ platform = process.platform, args = [], macGuest = false, env = process.env } = {}) {
  if (env.AGLIT_DEV_COMPUTER_USE_ROOT && !args.includes('--compile-only')) {
    return {command: process.execPath, args: [path.join('scripts', 'dev', 'dev-computer-use.cjs')]};
  }
  if (platform === 'darwin' && macGuest && !args.includes('--compile-only')) {
    return {command: process.execPath, args: [path.join('scripts', 'dev', 'dev-mac-native-stack.cjs')]};
  }
  const hostOnly = args.includes('--preset=lean') || args.includes('--compile-only');
  if (platform === 'darwin' && hostOnly) {
    return {
      command: process.execPath,
      args: [
        path.join('packages', 'desktop-app', 'controller-dev', 'start-mac-host.cjs'),
        ...args.filter(argument => !argument.startsWith('--preset=') && argument !== '--print-command-selection' && argument !== '--headless' && argument !== '--'),
      ],
    };
  }
  if (platform === 'darwin' && (args.includes('--headless') || !process.stdin.isTTY || spawnSync('tmux', ['-V'], {stdio: 'ignore'}).status !== 0)) {
    return {command: process.execPath, args: [path.join('scripts', 'dev', 'dev-mac-native-stack.cjs')]};
  }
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
  if (process.platform === 'win32' && !process.argv.includes('--print-command-selection')) {
    const { identifyProject, launchProjectDevelopment } = require('./windows-project-development.cjs');
    const project = identifyProject(root);
    if (project) {
      launchProjectDevelopment(root, project, process.argv.slice(2))
        .then(code => { process.exitCode = code; })
        .catch(error => {
          console.error('[dev] ' + error.message);
          process.exitCode = 1;
        });
      return;
    }
  }
  if (process.argv.includes('--sync-only')) {
    throw new Error('--sync-only requires a registered Windows project mount');
  }

  // Resolve the native app/profile from the same local configuration as the
  // shared stack before forwarding those selectors to its children.
  const fs = require('node:fs');
  const environmentFile = path.join(root, '.env.development');
  if (fs.existsSync(environmentFile)) {
    const configured = require('node:util').parseEnv(fs.readFileSync(environmentFile, 'utf8'));
    for (const [name, value] of Object.entries(configured)) {
      if (process.env[name] === undefined) process.env[name] = value;
    }
  }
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
        AGLIT_DEV_WITH_ELECTRON: '0',
        AGLIT_DEV_ELECTRON_ENABLED: '0',
        AGLIT_SKIP_LEAN_VM: '1',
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
  // Combined/mobile stacks retain their existing services, but Desktop now
  // starts the Host app and never needs a separate VM preflight.
  if (process.platform === 'darwin') process.env.AGLIT_SKIP_LEAN_VM = '1';
  const macGuest = require('./mac-development-environment.cjs').isMacVirtualMachine();
  if (!process.env.AGLIT_DEV_COMPUTER_USE_ROOT &&
      !process.argv.some(value => value.startsWith('--preset=') && value !== '--preset=default') &&
      !process.argv.includes('--compile-only')) {
    const sourceProfile = path.join(require('os').homedir(), '.aglit-ai/dev/local/Aglit Computer Use');
    if (require('fs').existsSync(path.join(sourceProfile, 'installation.json'))) {
      const environment = { ...process.env, NODE_ENV: 'development', AGLIT_DEV_SOURCE_ROOT: root, AGLIT_DEV_COMPUTER_USE_ROOT: sourceProfile };
      require('../../packages/desktop-app/shared/computer-use-development.cjs').readComputerUseDevelopment(environment);
      Object.assign(process.env, environment);
    }
  }
  const selection = selectDevCommands({ args: process.argv.slice(2), macGuest });
  const computerUse = selection.args[0] === path.join('scripts', 'dev', 'dev-computer-use.cjs');
  if (!computerUse && process.platform === 'darwin' && !macGuest && (selection.command === 'bash' || selection.args[0] === path.join('scripts', 'dev', 'dev-mac-native-stack.cjs'))) {
    const hostArguments = process.argv.slice(2).filter(value => !value.startsWith('--preset=') &&
      value !== '--print-command-selection' && value !== '--headless' && value !== '--');
    const selected = require('../../packages/desktop-app/controller-dev/start-mac-host.cjs').options(hostArguments);
    process.env.AGLIT_MAC_STORE_DEVELOPMENT_APP = selected.app;
    process.env.AGLIT_MAC_STORE_DESKTOP_SOURCE_ROOT = selected.desktopSourceRoot;
    if (selected.profileId) process.env.AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID = selected.profileId;
  }
  if (process.argv.includes('--print-command-selection')) {
    process.stdout.write(`${JSON.stringify({ ...selection, environment: Object.fromEntries(['AGLIT_DEV_LEAN', 'AGLIT_DEV_WITH_PUBLIC_API', 'AGLIT_DEV_WITH_WEB', 'AGLIT_DEV_WITH_ELECTRON', 'AGLIT_DEV_WITH_MOBILE', 'AGLIT_DEV_WATCH_WORKSPACES', 'AGLIT_DEV_WATCH_INTERFACES', 'AGLIT_DEV_WATCH_PUBLIC_CHAT', 'AGLIT_DEV_BUILD_NATIVE_HELPERS', 'AGLIT_DEV_BOOT_MOBILE_SIMULATOR', 'AGLIT_MAC_STORE_DEVELOPMENT_APP', 'AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID'].map(name => [name, process.env[name]])) }, null, 2)}\n`);
    return;
  }

  // Hold source ownership across cold preparation and the existing shared stack.
  if (!computerUse && process.env.AGLIT_DEV_WITH_ELECTRON === '1') require('./source-preparation.cjs').prepareDevelopmentSourceFiles();

  if (!computerUse && (process.env.AGLIT_DEV_WITH_PUBLIC_API === '1' || process.env.AGLIT_DEV_WITH_WEB === '1' ||
      (macGuest || process.platform === 'win32') && process.env.AGLIT_DEV_WITH_ELECTRON === '1')) {
    require('./shared-stack-prerequisites.cjs').prepareSharedStack({
      publicApi: process.env.AGLIT_DEV_WITH_PUBLIC_API === '1', web: process.env.AGLIT_DEV_WITH_WEB === '1',
    });
  }

  const isWin = process.platform === 'win32';
  process.env.AGLIT_SKIP_GCP_SETUP = process.env.AGLIT_SKIP_GCP_SETUP || '1';
  process.env.AGLIT_SKIP_GCP_CHECK = process.env.AGLIT_SKIP_GCP_CHECK || '1';

  // On macOS/Linux, dev-tmux checks the local credential store before tmux starts.
  if (isWin) {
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
    stdio: isWin ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    shell: false,
    windowsHide: true,
  });

  const stop = signal => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    // Windows kill signals bypass the child's native VM shutdown and join.
    if (isWin && child.connected) child.send({ kind: 'aglit-development-stop-v1' }, () => {});
    else child.kill(signal);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(signal));
  process.on('message', message => {
    if (message && Object.keys(message).join(',') === 'kind' && message.kind === 'aglit-development-stop-v1') stop('SIGTERM');
  });
  child.once('error', error => { console.error(error.message); process.exitCode = 1; });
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
