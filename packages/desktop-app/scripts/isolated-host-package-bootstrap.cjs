'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseBootstrapConfiguration } = require('./isolated-host-bootstrap-config.cjs');

function configurePackagedHostEnvironment(configuration, env = process.env) {
  const config = parseBootstrapConfiguration(configuration);
  const forbidden = [
    'AGLIT_USER_DATA_PATH',
    'AGLIT_API_SDK_IPC_CONFIG_PATH',
    'AGLIT_MANAGED_DEVICE_ID',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_DEPLOY_GENERATION_ID',
    'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
    'AGLIT_ISOLATED_HOST_RENDERER_DIRECTORY',
    'AGLIT_LOCAL_DESKTOP_RUNTIME_PORT',
    'SERVER_PORT',
    'VITE_API_PORT',
    'PORT',
    'NODE_OPTIONS',
    'NODE_PATH',
    'AGLIT_PUBLIC_API_URL',
    'GOOGLE_LOGIN_CLIENT_ID',
    'AGLIT_LOCAL_DEV_DOMAIN_ROOT',
    'AGLIT_LOCAL_APP_HOSTNAME',
    'AGLIT_LOCAL_PUBLIC_API_PORT',
  ];
  if (
    forbidden.some(key => Boolean(env[key])) ||
    [
      'AGLIT_MANAGED_DEVICE',
      'AGLIT_MANAGED_RUNTIME',
      'AGLIT_LOCAL_GUEST',
      'AGLIT_REMOTE_ACCESS_ENABLED',
      'AGLIT_REMOTE_TUNNELS_ENABLED',
    ].some(key => env[key] && env[key] !== '0') ||
    (env.NODE_ENV && env.NODE_ENV !== 'development')
  )
    throw new Error('Inherited runtime authority or configuration is forbidden');
  Object.assign(env, {
    NODE_ENV: 'development',
    AGLIT_REMOTE_ACCESS_ENABLED: '0',
    AGLIT_REMOTE_TUNNELS_ENABLED: '0',
    GOOGLE_LOGIN_CLIENT_ID: config.googleLoginClientId,
    AGLIT_PUBLIC_API_URL: config.publicApiOrigin,
    AGLIT_LOCAL_DESKTOP_RUNTIME_PORT: '55217',
  });
}

async function startPackagedHostShell() {
  // Fixed package-relative code/config/renderer. No caller paths, commands or profile import.
  configurePackagedHostEnvironment(
    JSON.parse(fs.readFileSync(path.join(__dirname, 'host-config.json'), 'utf8'))
  );
  const native = require('./native/local-host-shell-main.js');
  const { app } = require('electron');
  if (!app.isPackaged || process.platform !== 'darwin' || app.isReady())
    throw new Error('Fresh packaged physical Mac process required');
  process.argv.push('--aglit-isolated-local-host-shell');
  // The native entry checks physical provenance, isolated profile and real OAuth before target creation.
  return native.startIsolatedLocalHostShellEntry(path.join(__dirname, 'renderer'));
}

module.exports = {
  parseBootstrapConfiguration,
  configurePackagedHostEnvironment,
  startPackagedHostShell,
};
if (require.main === module) {
  void startPackagedHostShell().catch(() => {
    console.error('Nonproduction isolated host startup denied');
    require('electron').app.exit(1);
  });
}
