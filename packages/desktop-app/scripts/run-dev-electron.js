const { spawn, spawnSync } = require('child_process');
const { randomUUID } = require('crypto');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');
const { applyDevUserDataIsolation } = require('./dev-user-data');

const args = process.argv.slice(2);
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
  // Every nodemon watcher owns one launcher lineage. Nodemon can leave the previous
  // command's shell behind during a rebuild; the stable lineage lets the replacement
  // retire only its own orphan without disrupting another agent's healthy dev stack.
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
  });
  if (result.error) {
    throw result.error;
  }
  if (typeof result.status === 'number' && result.status !== 0) {
    throw new Error(`bundle-node.js failed with exit code ${result.status}`);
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

if (process.platform === 'darwin') {
  const appName =
    env.AGLIT_DEV_ELECTRON_NAME || (env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)');
  try {
    const { distPath, updated } = prepareDevElectronDist({ appName });
    if (distPath) {
      env.ELECTRON_OVERRIDE_DIST_PATH = distPath;
      const resourcesPath = path.join(distPath, `${appName}.app`, 'Contents', 'Resources');
      const runtimeRoot = path.join(resourcesPath, 'app.asar.unpacked');
      env.AGLIT_AI_PATH = resourcesPath;
      env.AGLIT_RUNTIME_ROOT = runtimeRoot;
      console.log(`Using dev bundle resources root: ${resourcesPath}`);
      if (updated) {
        console.log(`✅ Prepared Electron dev bundle name: ${appName}`);
      }
    }
  } catch (error) {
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

const nodemonBin = require.resolve('nodemon/bin/nodemon.js');
const nodemonArgs = [...args];

// An explicit proof run must survive unrelated edits in the shared workspace.
// Keep nodemon's manual `rs` command available; ordinary dev still reloads automatically.
if (process.env.AGLIT_DEV_AUTO_RESTART === '0') {
  nodemonArgs.push('--ignore', '**/*');
  console.log(
    '[run-dev-electron] Validation mode: automatic Electron restarts are deferred. Type rs to rebuild/restart after edits; restart dev without AGLIT_DEV_AUTO_RESTART=0 to restore automatic reloads.'
  );
}

if (skipElectronTypecheck && !nodemonArgs.includes('--exec')) {
  const fastExecCommand = [
    'node scripts/build-electron-main.js',
    'node scripts/build-mcp-stdio-server.js',
    'node scripts/sync-runtime-scripts.js',
    'node scripts/launch-electron.js dist-electron/desktop-app/electron/main.js',
  ].join(' && ');
  nodemonArgs.push('--exec', fastExecCommand);
  console.log(
    '[run-dev-electron] Fast dev mode: skipping blocking Electron/API type checks and reusing existing build output.'
  );
} else if (runStrictElectronTypecheck) {
  console.log('[run-dev-electron] Strict dev mode: blocking on Electron/API type checks.');
}

const child = spawn(process.execPath, [nodemonBin, ...nodemonArgs], {
  stdio: 'inherit',
  env,
});

child.on('exit', code => {
  process.exit(code ?? 0);
});

process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
