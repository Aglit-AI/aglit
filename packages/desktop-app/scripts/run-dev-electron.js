const { spawnSync } = require('child_process');
const { randomUUID, createHash } = require('crypto');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');
const { applyDevUserDataIsolation } = require('./dev-user-data');

if (process.argv.length > 2) {
  throw new Error(
    'run-dev-electron.js takes no arguments; configure development through AGLIT_DEV_* environment options.'
  );
}
// This launcher is exclusively for local development. A managed terminal can
// inherit NODE_ENV=production; never let that select production data or startup.
process.env.NODE_ENV = 'development';
const envFile = path.resolve(__dirname, '..', '..', '..', '.env.development');
const platformSuffix =
  process.platform === 'darwin'
    ? 'macos'
    : process.platform === 'win32'
      ? 'windows'
      : process.platform === 'linux'
        ? 'linux'
        : process.platform;
const platformEnvFile = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  `.env.development.${platformSuffix}`
);
if (process.env.NODE_ENV !== 'production' && fs.existsSync(envFile)) {
  if (fs.existsSync(platformEnvFile)) {
    dotenv.config({ path: platformEnvFile });
  }
  dotenv.config({ path: envFile });
}
applyDevUserDataIsolation(process.env, {
  force: String(process.env.NODE_ENV || '').toLowerCase() !== 'production',
});
if (
  String(process.env.NODE_ENV || '').toLowerCase() !== 'production' &&
  !String(process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA || '').trim()
) {
  process.env.AGLIT_DEV_USE_PACKAGED_USER_DATA = '0';
}

// Ensure node_modules/.bin is in PATH so that tools like `tsc` are available
// to child processes (nodemon, cmd.exe) that don't inherit pnpm's PATH setup.
const workspaceRoot = path.resolve(__dirname, '..', '..', '..');
const binDirs = [
  path.join(workspaceRoot, 'node_modules', '.bin'),
  path.join(__dirname, '..', 'node_modules', '.bin'),
];
const existingPath = process.env.PATH || process.env.Path || '';
const pathWithBins = [...binDirs, existingPath].join(path.delimiter);

const env = {
  ...process.env,
  PATH: pathWithBins,
  Path: pathWithBins,
  NODE_ENV: process.env.NODE_ENV || 'development',
  AGLIT_DESKTOP_DIST_DIR: 'packages/desktop-app/dist-dev',
  AGLIT_ELECTRON_DIST_DIR: process.env.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron',
  AGLIT_DISABLE_DIST_CACHE: '1',
  // Each watcher has one stable launcher lineage for ownership diagnostics.
  AGLIT_DEV_ELECTRON_WATCHER_ID: process.env.AGLIT_DEV_ELECTRON_WATCHER_ID || randomUUID(),
};
if (env.NODE_ENV !== 'production') {
  delete env.AGLIT_SUPERVISED_GENERATION;
  delete env.AGLIT_DEPLOY_GENERATION_ID;
  delete env.AGLIT_MANAGED_GENERATION_NICE;
}

const runStrictElectronTypecheck = String(env.AGLIT_DEV_STRICT_ELECTRON_TSC || '0') === '1';
const skipElectronTypecheck = !runStrictElectronTypecheck;
if (skipElectronTypecheck) {
  env.AGLIT_SKIP_ELECTRON_TYPE_CHECK = '1';
}

const ensureBundledNodeRuntime = () => {
  const bundleScriptPath = path.resolve(__dirname, 'bundle-node.js');
  const result = spawnSync(process.execPath, [bundleScriptPath], {
    stdio: 'inherit',
    env,
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  if (typeof result.status === 'number' && result.status !== 0) {
    throw new Error(`bundle-node.js failed with exit code ${result.status}`);
  }
};

const ensureDevelopmentOAuthProxy = resourcesPath => {
  const source = env.AGLIT_DEV_OAUTH_PROXY_DIRECTORY;
  if (!source) return;
  if (env.NODE_ENV !== 'development' || process.platform !== 'darwin' || process.arch !== 'arm64' ||
      !path.isAbsolute(source) || fs.realpathSync(source) !== source) throw new Error('Native development OAuth resources required');
  const { oauthProxyLibraryRelease, checkOAuthProxyExecutable } = require('../../host-setup-shared/src/contracts/oauth-proxy-release.cjs');
  const directory = value => { const stat = fs.lstatSync(value);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 18) || fs.realpathSync(value) !== value) throw new Error('Owned OAuth resource directory required'); };
  const read = file => { const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { const before = fs.fstatSync(descriptor); if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid() || (before.mode & 18) || before.size < 1 || before.size > 268435456 || fs.realpathSync(file) !== file) throw new Error('Owned OAuth resource file required');
      const bytes = fs.readFileSync(descriptor), after = fs.fstatSync(descriptor), named = fs.lstatSync(file);
      if (['dev','ino','size','mtimeMs','ctimeMs','mode'].some(key => before[key] !== after[key] || after[key] !== named[key])) throw new Error('OAuth resource changed');
      return bytes;
    } finally { fs.closeSync(descriptor); } };
  directory(source); directory(resourcesPath);
  const target = path.join(resourcesPath, 'cli-proxy-api');
  if (!fs.existsSync(target)) fs.mkdirSync(target, { mode: 448 }); directory(target);
  for (const name of ['cli-proxy-api', 'LICENSE']) {
    const bytes = read(path.join(source, name));
    if (name === 'cli-proxy-api' ? checkOAuthProxyExecutable(bytes, 'darwin-arm64') !== 'vendor' :
      createHash('sha256').update(bytes).digest('hex') !== oauthProxyLibraryRelease.licenseSha256) throw new Error('Pinned development OAuth resource required');
    const file = path.join(target, name);
    if (fs.existsSync(file)) { if (!read(file).equals(bytes)) throw new Error('Existing development OAuth resource preserved'); }
    else fs.writeFileSync(file, bytes, { flag: 'wx', mode: name === 'LICENSE' ? 420 : 493 });
  }
};

if (typeof env.AGLIT_DISABLE_GOOGLE_ANALYTICS === 'undefined') {
  env.AGLIT_DISABLE_GOOGLE_ANALYTICS = '1';
}
if (typeof env.AGLIT_DISABLE_CLOUDFLARE_ANALYTICS === 'undefined') {
  env.AGLIT_DISABLE_CLOUDFLARE_ANALYTICS = '1';
}

if (env.NODE_ENV !== 'production' && typeof env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL === 'undefined') {
  env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL = `http://127.0.0.1:${
    env.AGLIT_LOCAL_PUBLIC_API_PORT || env.PUBLIC_API_PORT || '8787'
  }/api/models/v1`;
}

if (env.NODE_ENV !== 'production' && typeof env.AGLIT_ANALYTICS_DEBUG === 'undefined') {
  env.AGLIT_ANALYTICS_DEBUG = '1';
}

if (process.platform === 'darwin' && !env.AGLIT_DESKTOP_VM_DEV_SOURCE_ROOT) {
  const appName =
    env.AGLIT_DEV_ELECTRON_NAME || (env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)');
  try {
    const bundleId = env.AGLIT_DEV_BUNDLE_ID || 'ai.aglit-dev.desktop';
    const { distPath, updated } = prepareDevElectronDist({ appName, bundleId });
    if (distPath) {
      env.ELECTRON_OVERRIDE_DIST_PATH = distPath;
      const resourcesPath = path.join(distPath, `${appName}.app`, 'Contents', 'Resources');
      const runtimeRoot = path.join(resourcesPath, 'app.asar.unpacked');
      ensureDevelopmentOAuthProxy(resourcesPath);
      env.AGLIT_AI_PATH = resourcesPath;
      env.AGLIT_RUNTIME_ROOT = runtimeRoot;
      console.log(`Using dev bundle resources root: ${resourcesPath}`);
      if (updated) {
        console.log(`✅ Prepared Electron dev bundle name: ${appName}`);
      }
    }
  } catch (error) {
    if (error.code === 'AGLIT_DEV_DIST_IN_USE' || env.AGLIT_DEV_OAUTH_PROXY_DIRECTORY) throw error;
    console.warn(
      '⚠️ Failed to prepare custom Electron dev bundle; continuing with default.',
      error
    );
  }
}

try {
  ensureBundledNodeRuntime();
} catch (error) {
  console.error('❌ Failed to ensure bundled Node runtime for Electron dev dist.', error);
  process.exit(1);
}

require('./dev-electron-watcher').runDevElectronWatcher(env, {
  strict: runStrictElectronTypecheck,
});
