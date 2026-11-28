#!/usr/bin/env node

if (process.platform === 'darwin') {
  require('../packages/desktop-app/controller-dev/start-mac-host.cjs').main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const devEnv = { ...process.env };
// This launcher starts an isolated development runtime. Do not let the later
// macOS dotenv load opt it into packaged data while keeping isolated ports.
devEnv.AGLIT_DEV_USE_PACKAGED_USER_DATA ||= '0';
delete devEnv.AGLIT_SUPERVISED_GENERATION;
delete devEnv.AGLIT_DEPLOY_GENERATION_ID;
delete devEnv.AGLIT_MANAGED_GENERATION_NICE;

// Keep desktop-only dev outside both the packaged supervisor port (49118) and
// its managed generation pool (49217 + n*20). These must be assigned before
// dev-watch loads .env.development, whose legacy 492xx values otherwise win
// over dev-watch's fallback defaults and let dev/prod reuse the same sockets.
devEnv.SERVER_PORT ||= '55217';
devEnv.PORT ||= devEnv.SERVER_PORT;
devEnv.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN ||=
  require('../packages/desktop-app/scripts/dev-user-data').resolveDevRemoteAccessOrigin(devEnv);
const localRemoteAccessUrl = new URL(devEnv.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN);
if (
  !/^https?:$/.test(localRemoteAccessUrl.protocol) ||
  localRemoteAccessUrl.username ||
  localRemoteAccessUrl.password ||
  localRemoteAccessUrl.search ||
  localRemoteAccessUrl.hash ||
  localRemoteAccessUrl.pathname !== '/'
) {
  throw new Error(
    `AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN must be an HTTP(S) origin: ${devEnv.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN}`
  );
}
devEnv.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN = localRemoteAccessUrl.origin;
devEnv.REMOTE_ACCESS_SERVER_PORT =
  localRemoteAccessUrl.port || (localRemoteAccessUrl.protocol === 'https:' ? '443' : '80');
devEnv.REMOTE_CHAT_PORT ||= '55219';
devEnv.REMOTE_WEBHOOK_PORT ||= '55220';
devEnv.ELECTRON_BRIDGE_PORT ||= '55221';
devEnv.VITE_REMOTE_ACCESS_SERVER_PORT = devEnv.REMOTE_ACCESS_SERVER_PORT;
// Remote-scoped UI verification must traverse the local Public API so it receives the same
// signed worker identity as production. Keep the desktop-only path lean by omitting the local
// model proxy; Codex traffic continues through the supervised signed relay configured below.
devEnv.AGLIT_DEV_WITH_PUBLIC_API ||= '1';
devEnv.AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY ||= '0';
devEnv.AGLIT_DEV_WITH_WEB ||= '1';

// Route both provider modes through the already supervised signed relay unless the caller supplied
// another live target. This keeps provider execution independent from the local Public API worker.
const signedModelProxyBaseUrl = `http://127.0.0.1:${
  devEnv.AGLIT_CODEX_SIGNED_PROXY_PORT || '49281'
}/backend-api/codex`;
devEnv.AGLIT_LOCAL_MODEL_PROXY_BASE_URL ||= signedModelProxyBaseUrl;
const localPublicApiPorts = new Set([
  devEnv.AGLIT_LOCAL_PUBLIC_API_PORT || '8787',
  devEnv.PUBLIC_API_PORT || '8787',
]);
let configuredPublicModelProxyUrl;
try {
  configuredPublicModelProxyUrl = devEnv.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL
    ? new URL(devEnv.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL)
    : null;
} catch {
  configuredPublicModelProxyUrl = null;
}
const configuredPublicProxyIsUnstartedLocalWorker =
  configuredPublicModelProxyUrl &&
  ['127.0.0.1', 'localhost', '::1'].includes(configuredPublicModelProxyUrl.hostname) &&
  localPublicApiPorts.has(configuredPublicModelProxyUrl.port || '80');
if (!configuredPublicModelProxyUrl || configuredPublicProxyIsUnstartedLocalWorker) {
  devEnv.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL = signedModelProxyBaseUrl;
}

// A managed VM has one device identity even when packaged prod and local dev
// run side by side. Keep their state/session directories isolated, but seed
// dev with the same routing id and signing key so a scoped local route does
// not reject the machine as a different or unknown device. Dev does not
// inherit enableAnywhereAccess, so it cannot replace the production tunnel.
{
  const { getDefaultDevUserDataPath } = require('../packages/desktop-app/scripts/dev-user-data');
  const devUserData = getDefaultDevUserDataPath({ env: devEnv });
  const prodUserData = devUserData.replace(/Aglit AI \(Dev\)$/, 'Aglit AI');
  const prodSettingsPath = path.join(prodUserData, 'system-settings.json');
  try {
    const prodSettings = JSON.parse(fs.readFileSync(prodSettingsPath, 'utf8'))?.settings || {};
    const deviceId = String(prodSettings.remoteAccessDeviceId || '').trim();
    if (prodSettings.runInVirtualMachine === true && deviceId) {
      devEnv.AGLIT_MANAGED_DEVICE = '1';
      devEnv.AGLIT_MANAGED_DEVICE_ID = deviceId;
      devEnv.AGLIT_REMOTE_ACCESS_DEVICE_ID = deviceId;
      const deviceName = String(prodSettings.remoteAccessDeviceName || '').trim();
      if (deviceName) devEnv.AGLIT_REMOTE_ACCESS_DEVICE_NAME = deviceName;

      const prodKeyPath = path.join(prodUserData, 'app-rsa-key.pem');
      const devKeyPath = path.join(devUserData, 'app-rsa-key.pem');
      if (fs.existsSync(prodKeyPath)) {
        fs.mkdirSync(devUserData, { recursive: true });
        if (fs.existsSync(devKeyPath)) {
          const backupPath = path.join(devUserData, 'app-rsa-key.standalone-backup.pem');
          if (!fs.existsSync(backupPath)) fs.copyFileSync(devKeyPath, backupPath);
        }
        fs.copyFileSync(prodKeyPath, devKeyPath);
        fs.chmodSync(devKeyPath, 0o600);
      }
    }
  } catch (error) {
    console.warn(`[dev:desktop-only] Managed identity seed skipped: ${error.message}`);
  }
}

spawnSync(process.execPath, [path.join('scripts', 'dev', 'run-lean-vm-preflight.js')], {
  cwd: root,
  stdio: 'inherit',
  env: devEnv,
});
process.env.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';
devEnv.AGLIT_LEAN_VM_PREFLIGHT_DONE = '1';

const child = spawn('node', [path.join('scripts', 'dev', 'dev-watch.js')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...devEnv,
    NODE_ENV: 'development',
    AGLIT_DEV_DESKTOP_ONLY: '1',
    AGLIT_DEV_LOG_DIR:
      process.env.AGLIT_DEV_LOG_DIR || path.join('/tmp', 'aglit-dev-desktop-only-logs'),
  },
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
}
