const os = require('node:os');
const path = require('node:path');
const { assertIsolatedDevUserDataPath } = require('../shared/user-data-isolation');
const { resolveDevManagedDeviceId } = require('./dev-managed-device');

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

// Shared data is accessed through the packaged runtime's authenticated remote API.
// It never changes the development process's database or supervisor state directory.
function shouldUsePackagedDataOwner(env = process.env) {
  return ['1', 'true', 'yes'].includes(
    String(env.AGLIT_DEV_USE_PACKAGED_USER_DATA || '')
      .trim()
      .toLowerCase()
  );
}

function resolveDevRemoteAccessOrigin(env = process.env) {
  const shared = shouldUsePackagedDataOwner(env);
  if (env.AGLIT_DEV_COMPUTER_USE_ROOT) {
    if (shared) throw new Error('Source Computer Use requires its isolated development profile');
    const receipt = require('../shared/computer-use-development.cjs').readComputerUseDevelopment(env);
    const origin = `http://127.0.0.1:${receipt.ports[1]}`;
    if (env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN && new URL(env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN).origin !== origin ||
        env.AGLIT_LOCAL_REMOTE_ACCESS_PORT && String(env.AGLIT_LOCAL_REMOTE_ACCESS_PORT) !== String(receipt.ports[1]))
      throw new Error('Development renderer must use its original Computer Use profile port');
    return origin;
  }
  if (env.AGLIT_DEV_SQUAD_CONFIG || env.AGLIT_DEV_SQUAD_API_ORIGIN) {
    if (shared) throw new Error('Development Squad requires isolated development data');
    // Packaged tool terminals may inherit the production origin. Squad mode
    // derives its listener from the existing explicit dev port setting instead.
    return `http://127.0.0.1:${env.AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT || ISOLATED_DEV_PORTS.REMOTE_ACCESS_SERVER_PORT}`;
  }
  const explicitOrigin = String(env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN || '').trim();
  const explicitPort = String(env.AGLIT_LOCAL_REMOTE_ACCESS_PORT || '').trim();
  const defaultPort = shared ? '49118' : ISOLATED_DEV_PORTS.REMOTE_ACCESS_SERVER_PORT;
  const value = explicitOrigin || `http://127.0.0.1:${explicitPort || defaultPort}`;
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN must be an HTTP(S) origin');
  }
  // Packaged data requires the explicit shared-data opt-in, even when a managed
  // parent shell left its packaged origin in the development launch environment.
  if (
    !shared &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    url.port === '49118'
  ) {
    throw new Error(
      'Packaged development data requires AGLIT_DEV_USE_PACKAGED_USER_DATA=1; remove packaged AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN/PORT overrides for isolated mode'
    );
  }
  // Do not silently select an isolated runtime while claiming to share packaged data.
  // The stable packaged remote listener owns routing across generation replacement.
  if (
    shared &&
    (url.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.port !== '49118' ||
      (explicitPort && explicitPort !== '49118'))
  ) {
    throw new Error(
      'Shared development data requires the packaged stable remote listener on localhost:49118; remove conflicting AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN/PORT overrides'
    );
  }
  return url.origin;
}

// A tmux session can export an isolated origin while the env file opts into the
// packaged listener. Keep that pair together so the public API process can start.
function reconcileInheritedPackagedOrigin(env = process.env, readValue = () => null) {
  if (!shouldUsePackagedDataOwner(env)) return false;
  const origin = String(env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN || '').trim();
  const port = String(env.AGLIT_LOCAL_REMOTE_ACCESS_PORT || '').trim();
  let originPort = '';
  if (origin) {
    try {
      originPort = new URL(origin).port;
    } catch {
      originPort = '';
    }
  }
  const conflicts = (origin && originPort !== '49118') || (port && port !== '49118');
  if (!conflicts) return false;
  const fileOrigin = String(readValue('AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN') || '').trim();
  const filePort = String(readValue('AGLIT_LOCAL_REMOTE_ACCESS_PORT') || '').trim();
  if (fileOrigin) env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN = fileOrigin;
  else delete env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN;
  if (filePort) env.AGLIT_LOCAL_REMOTE_ACCESS_PORT = filePort;
  else delete env.AGLIT_LOCAL_REMOTE_ACCESS_PORT;
  return true;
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

  const packagedUserDataPath = getDefaultDevUserDataPath({ ...options, env }).replace(
    /Aglit AI \(Dev\)$/,
    'Aglit AI'
  );
  const expandPath = value =>
    value.startsWith('~/') ? path.join(options.homeDir || os.homedir(), value.slice(2)) : value;
  for (const value of [userDataPath, electronUserDataPath]) {
    for (const name of ['Aglit AI', 'Aglit Computer Use']) {
      assertIsolatedDevUserDataPath(expandPath(value), path.join(path.dirname(packagedUserDataPath), name));
    }
  }
  const remoteAccessOrigin = resolveDevRemoteAccessOrigin(env);
  if (
    shouldUsePackagedDataOwner(env) ||
    env.AGLIT_DEV_SQUAD_CONFIG ||
    env.AGLIT_DEV_SQUAD_API_ORIGIN
  ) {
    env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN = remoteAccessOrigin;
  }

  // A local dev runtime is never a managed deployment candidate, even when its
  // terminal was created by the packaged app.
  delete env.AGLIT_SUPERVISED_GENERATION;
  delete env.AGLIT_DEPLOY_GENERATION_ID;
  delete env.AGLIT_MANAGED_GENERATION_NICE;
  // Packaged terminals also inherit fleet registration claims. Keeping them lets
  // a source API repoint the production device tunnel at its isolated dev port.
  delete env.AGLIT_MANAGED_DEVICE;
  delete env.AGLIT_IS_PACKAGED;
  env.AGLIT_RUNTIME_MODE = 'development';
  const devScheme = String(env.AGLIT_DEV_APP_SCHEME || 'aglit-ai-dev').trim();
  if (!/^[a-z][a-z0-9+.-]*$/.test(devScheme) || devScheme === 'aglit-ai') {
    throw new Error('Development must use its own application URL scheme');
  }
  env.AGLIT_APP_SCHEME = devScheme;

  if (env.AGLIT_DEV_SQUAD_CONFIG || env.AGLIT_DEV_SQUAD_API_ORIGIN) {
    if (shouldUsePackagedDataOwner(env)) {
      throw new Error('Development Squad requires isolated development data');
    }
    const origin = new URL(
      env.AGLIT_DEV_SQUAD_API_ORIGIN ||
        `http://127.0.0.1:${env.AGLIT_LOCAL_PUBLIC_API_PORT || '8787'}`
    );
    if (
      origin.protocol !== 'http:' ||
      origin.hostname !== '127.0.0.1' ||
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    ) {
      throw new Error(
        'Development Squad API must use the local Worker or its loopback SSH forward'
      );
    }
    env.AGLIT_PUBLIC_API_URL = origin.origin;
  }

  env.AGLIT_USER_DATA_PATH = userDataPath;
  env.AGLIT_ELECTRON_USER_DATA_PATH = electronUserDataPath;
  // Tool servers must never reuse an IPC endpoint inherited from production.
  env.AGLIT_SDK_IPC_DIR = path.join(expandPath(userDataPath), 'ipc');
  env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(env.AGLIT_SDK_IPC_DIR, 'sdk-ipc.json');
  delete env.AGLIT_PRODUCTION_RUNTIME_RELEASE;
  env.AGLIT_RUNTIME_CHANNEL = 'dev';
  const managedDeviceId = resolveDevManagedDeviceId(expandPath(userDataPath));
  delete env.AGLIT_MANAGED_DEVICE_ID;
  delete env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  if (managedDeviceId) env.AGLIT_REMOTE_ACCESS_DEVICE_ID = managedDeviceId;
  if (!managedDeviceId && (env.AGLIT_DEV_SQUAD_CONFIG || env.AGLIT_DEV_SQUAD_API_ORIGIN)) {
    throw new Error(
      'Development Squad requires an installed development key matching the managed registry'
    );
  }
  env.AGLIT_PUBLIC_API_BASE_URL = env.AGLIT_DEV_PUBLIC_API_BASE_URL || 'https://console.aglit.app';
  for (const [key, fallback] of Object.entries(ISOLATED_DEV_PORTS)) {
    env[key] = String(env[`AGLIT_DEV_${key}`] || '').trim() || fallback;
  }
  env.AGLIT_DEV_WITH_ELECTRON = String(env.AGLIT_DEV_ELECTRON_ENABLED || '').trim() || '1';
  return { userDataPath, electronUserDataPath };
}

module.exports = {
  applyDevUserDataIsolation,
  getDefaultDevUserDataPath,
  ISOLATED_DEV_PORTS,
  shouldUsePackagedDataOwner,
  resolveDevRemoteAccessOrigin,
  reconcileInheritedPackagedOrigin,
};
