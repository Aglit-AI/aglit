const os = require('node:os');
const path = require('node:path');

const ISOLATED_DEV_PORTS = Object.freeze({
  SERVER_PORT: '55217',
  REMOTE_ACCESS_SERVER_PORT: '55218',
  REMOTE_CHAT_PORT: '55219',
  REMOTE_WEBHOOK_PORT: '55220',
  ELECTRON_BRIDGE_PORT: '55221',
  MODEL_PROXY_PORT: '55280',
});

function getDefaultDevUserDataPath({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
} = {}) {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Aglit AI (Dev)');
  }
  return path.join(homeDir, '.config', 'Aglit AI (Dev)');
}

function applyDevUserDataIsolation(env = process.env, options = {}) {
  if (!options.force && String(env.NODE_ENV || '').toLowerCase() === 'production') {
    return null;
  }

  // A dev command is often launched from an Aglit-owned terminal. That shell inherits the
  // packaged app's AGLIT_USER_DATA_PATH, but local dev must never open the production database.
  const userDataPath =
    String(env.AGLIT_DEV_USER_DATA_PATH || '').trim() ||
    getDefaultDevUserDataPath({ ...options, env });
  const electronUserDataPath =
    String(env.AGLIT_DEV_ELECTRON_USER_DATA_PATH || '').trim() || userDataPath;

  env.AGLIT_USER_DATA_PATH = userDataPath;
  env.AGLIT_ELECTRON_USER_DATA_PATH = electronUserDataPath;
  for (const [key, fallback] of Object.entries(ISOLATED_DEV_PORTS)) {
    env[key] = String(env[`AGLIT_DEV_${key}`] || '').trim() || fallback;
  }
  env.AGLIT_DEV_WITH_ELECTRON =
    String(env.AGLIT_DEV_ELECTRON_ENABLED || '').trim() || '1';
  return { userDataPath, electronUserDataPath };
}

module.exports = { applyDevUserDataIsolation, getDefaultDevUserDataPath, ISOLATED_DEV_PORTS };
