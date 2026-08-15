const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getLeanVmArgs, isManagedMacVm, selectDevCommands } = require('./dev');
const { scripts } = require('../../package.json');

function withSettings(runInVirtualMachine, callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-dev-preflight-'));
  const settingsPath = path.join(directory, 'system-settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ settings: { runInVirtualMachine } }), 'utf8');
  try {
    return callback(settingsPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('selects one lean cleanup for normal dev in a managed macOS VM', () => {
  withSettings(true, settingsPath => {
    const selection = selectDevCommands({
      platform: 'darwin',
      env: {
        AGLIT_DEV_LEAN_VM_PREFLIGHT: '1',
        AGLIT_MANAGED_VM_SETTINGS_PATH: settingsPath,
      },
    });

    assert.equal(selection.preflight.command, 'bash');
    assert.match(selection.preflight.args[0], /scripts\/dev\/lean-vm\.sh$/);
    assert.deepEqual(selection.startup, {
      command: 'sh',
      args: [path.join('scripts', 'dev', 'dev-tmux.sh')],
    });
  });
});

test('does not clean a physical Mac or non-macOS host', () => {
  withSettings(false, settingsPath => {
    const env = {
      AGLIT_DEV_LEAN_VM_PREFLIGHT: '1',
      AGLIT_MANAGED_VM_SETTINGS_PATH: settingsPath,
    };
    assert.equal(selectDevCommands({ platform: 'darwin', env }).preflight, null);
  });

  withSettings(true, settingsPath => {
    const env = {
      AGLIT_DEV_LEAN_VM_PREFLIGHT: '1',
      AGLIT_MANAGED_VM_SETTINGS_PATH: settingsPath,
    };
    assert.equal(selectDevCommands({ platform: 'linux', env }).preflight, null);
  });
});

test('does not clean dev commands that did not opt in, including dev:all and mobile simulator', () => {
  withSettings(true, settingsPath => {
    const selection = selectDevCommands({
      platform: 'darwin',
      env: { AGLIT_MANAGED_VM_SETTINGS_PATH: settingsPath },
    });
    assert.equal(selection.preflight, null);
  });
});

test('only normal dev opts into cleanup and every mobile dev alias keeps native runtimes disabled', () => {
  assert.match(scripts.dev, /AGLIT_DEV_LEAN_VM_PREFLIGHT=1/);
  assert.match(scripts.dev, /AGLIT_DEV_WITH_WEB=1/);
  assert.match(scripts['dev:lean'], /AGLIT_DEV_WITH_WEB=0/);
  assert.doesNotMatch(scripts['dev:all'], /AGLIT_DEV_LEAN_VM_PREFLIGHT/);
  assert.doesNotMatch(scripts['dev:mobile-sim'], /AGLIT_DEV_LEAN_VM_PREFLIGHT/);
  assert.match(scripts['dev:all'], /AGLIT_DEV_WITH_MOBILE=1/);
  assert.match(scripts['dev:mobile'], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  assert.match(scripts['dev:mobile-sim'], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_DESKTOP_ONLY=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_WITH_PUBLIC_API=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_WITH_WEB=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_WITH_MOBILE=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
});

test('honors skip and already-completed guards', () => {
  withSettings(true, settingsPath => {
    const base = {
      AGLIT_DEV_LEAN_VM_PREFLIGHT: '1',
      AGLIT_MANAGED_VM_SETTINGS_PATH: settingsPath,
    };
    assert.equal(
      selectDevCommands({ platform: 'darwin', env: { ...base, AGLIT_SKIP_LEAN_VM: '1' } })
        .preflight,
      null
    );
    assert.equal(
      selectDevCommands({
        platform: 'darwin',
        env: { ...base, AGLIT_LEAN_VM_PREFLIGHT_DONE: '1' },
      }).preflight,
      null
    );
  });
});

test('automatic preflight cannot stop the packaged managed app', () => {
  assert.deepEqual(getLeanVmArgs({ AGLIT_LEAN_VM_ARGS: '--dry-run --stop-managed-app' }), [
    '--dry-run',
  ]);
});

test('managed VM lean preflight prunes stale global session artifacts', () => {
  const leanVmScript = fs.readFileSync(path.join(__dirname, 'lean-vm.sh'), 'utf8');
  assert.match(leanVmScript, /prune_stale_session_artifacts/);
  assert.match(leanVmScript, /scripts\/dev\/prune-stale-sessions\.js/);
});

test('managed VM detection requires the canonical boolean setting', () => {
  withSettings('true', settingsPath => {
    assert.equal(
      isManagedMacVm({
        platform: 'darwin',
        env: { AGLIT_MANAGED_VM_SETTINGS_PATH: settingsPath },
      }),
      false
    );
  });
});

test('shared dev ports do not overlap the managed generation pool', () => {
  const tmuxScript = fs.readFileSync(path.join(__dirname, 'dev-tmux.sh'), 'utf8');
  const desktopOnlyScript = fs.readFileSync(
    path.join(__dirname, '..', 'dev-desktop-only.js'),
    'utf8'
  );
  assert.match(tmuxScript, /SERVER_PORT="\$\{SERVER_PORT:-55217\}"/);
  assert.match(tmuxScript, /REMOTE_ACCESS_SERVER_PORT="\$\{REMOTE_ACCESS_SERVER_PORT:-55218\}"/);
  assert.match(desktopOnlyScript, /devEnv\.SERVER_PORT \|\|= '55217'/);
  assert.match(desktopOnlyScript, /devEnv\.REMOTE_ACCESS_SERVER_PORT \|\|= '55218'/);
  assert.match(desktopOnlyScript, /devEnv\.REMOTE_CHAT_PORT \|\|= '55219'/);
  assert.match(desktopOnlyScript, /devEnv\.REMOTE_WEBHOOK_PORT \|\|= '55220'/);
  assert.match(desktopOnlyScript, /devEnv\.ELECTRON_BRIDGE_PORT \|\|= '55221'/);
  assert.match(desktopOnlyScript, /AGLIT_CODEX_SIGNED_PROXY_PORT \|\| '49281'/);
  assert.match(desktopOnlyScript, /devEnv\.AGLIT_LOCAL_MODEL_PROXY_BASE_URL \|\|=/);
  assert.match(desktopOnlyScript, /configuredPublicProxyIsUnstartedLocalWorker/);
  assert.match(
    desktopOnlyScript,
    /devEnv\.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL = signedModelProxyBaseUrl/
  );
  assert.match(tmuxScript, /Replacing stale tmux dev session/);
  assert.match(tmuxScript, /lsof -tiTCP:"\$SERVER_PORT"/);
});

test('healthy tmux reuse exits before preflight and native helper builds', () => {
  const tmuxScript = fs.readFileSync(path.join(__dirname, 'dev-tmux.sh'), 'utf8');
  const fastPath = tmuxScript.indexOf('# Fast-path an already healthy dev stack');
  const leanPreflight = tmuxScript.indexOf('run-lean-vm-preflight.js');
  const gcloudSetup = tmuxScript.indexOf('ensure-gcloud.js');
  const nativeBuild = tmuxScript.indexOf('build:sdk-xpc-broker');

  assert.ok(fastPath >= 0);
  assert.ok(fastPath < leanPreflight);
  assert.ok(fastPath < gcloudSetup);
  assert.ok(fastPath < nativeBuild);
  assert.match(
    tmuxScript.slice(fastPath, leanPreflight),
    /tmux has-session[\s\S]*lsof -tiTCP:[\s\S]*exit 0/
  );
});
