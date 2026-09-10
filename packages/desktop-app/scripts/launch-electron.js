const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');
const { prepareDevRuntimeEmulationRoot } = require('./prepare-dev-runtime-emulation');
const { resolveElectronMainEntry } = require('./utils/electron-dist-paths');
const { configureLocalDevNodeCa } = require('../../../scripts/dev/local-dev-node-ca');

const devLauncherLockDir = path.join(
  process.env.TMPDIR || '/tmp',
  'aglit-ai-dev-electron-launch.lock'
);
const devLauncherOwnerPath = path.join(devLauncherLockDir, 'owner.json');
let ownsDevLauncherLock = false;

const isProcessAlive = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const readDevLauncherOwner = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(devLauncherOwnerPath, 'utf8'));
    return {
      pid: Number(parsed.pid),
      watcherId: typeof parsed.watcherId === 'string' ? parsed.watcherId : '',
    };
  } catch {
    return null;
  }
};

const releaseDevLauncherLock = () => {
  if (!ownsDevLauncherLock) return;
  const owner = readDevLauncherOwner();
  if (owner?.pid === process.pid) {
    try {
      fs.unlinkSync(devLauncherOwnerPath);
    } catch {}
    try {
      fs.rmdirSync(devLauncherLockDir);
    } catch {}
  }
  ownsDevLauncherLock = false;
};

const acquireDevLauncherLock = () => {
  const watcherId = String(process.env.AGLIT_DEV_ELECTRON_WATCHER_ID || '').trim();
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      fs.mkdirSync(devLauncherLockDir);
      fs.writeFileSync(
        devLauncherOwnerPath,
        JSON.stringify({ pid: process.pid, watcherId, startedAt: new Date().toISOString() })
      );
      ownsDevLauncherLock = true;
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }

    const owner = readDevLauncherOwner();
    if (!owner || !isProcessAlive(owner.pid)) {
      try {
        fs.unlinkSync(devLauncherOwnerPath);
      } catch {}
      try {
        fs.rmdirSync(devLauncherLockDir);
      } catch {}
      continue;
    }

    console.log(
      `[launch-electron] Reusing dev Electron owned by launcher pid=${owner.pid}; ` +
        'this concurrent launcher will exit.'
    );
    return false;
  }
  throw new Error('Timed out acquiring the shared dev Electron launcher lease');
};

const rawArgs = process.argv.slice(2);
if (rawArgs.length === 0) {
  console.error('Usage: node scripts/launch-electron.js <main.js> [args...]');
  process.exit(1);
}

const env = { ...process.env };
const appendNodeOldSpaceLimit = (targetEnv, limitMb) => {
  const normalizedLimit = Number.parseInt(String(limitMb || ''), 10);
  if (!Number.isFinite(normalizedLimit) || normalizedLimit <= 0) {
    return;
  }
  const current = String(targetEnv.NODE_OPTIONS || '');
  if (current.includes('--max-old-space-size=')) {
    return;
  }
  targetEnv.NODE_OPTIONS = `${current} --max-old-space-size=${normalizedLimit}`.trim();
};

env.AGLIT_ELECTRON_MAIN_OLD_SPACE_MB = env.AGLIT_ELECTRON_MAIN_OLD_SPACE_MB || '2048';
appendNodeOldSpaceLimit(env, env.AGLIT_ELECTRON_MAIN_OLD_SPACE_MB);
const packageDir = path.resolve(__dirname, '..');
let resolvedMainEntry = rawArgs[0];
if (env.AGLIT_ELECTRON_DIST_DIR) {
  resolvedMainEntry = resolveElectronMainEntry({ packageDir });
  if (path.basename(rawArgs[0]) === 'runtime-supervisor.js') {
    resolvedMainEntry = path.join(path.dirname(resolvedMainEntry), 'runtime-supervisor.js');
  }
}
if (!path.isAbsolute(resolvedMainEntry)) {
  resolvedMainEntry = path.resolve(process.cwd(), resolvedMainEntry);
}
if (!fs.existsSync(resolvedMainEntry)) {
  console.error(`❌ Electron main entry not found: ${resolvedMainEntry}`);
  process.exit(1);
}
const args = [resolvedMainEntry, ...rawArgs.slice(1)];

let electronBin = null;
const isDevMode = env.NODE_ENV !== 'production';
if (isDevMode) {
  // A local launcher may inherit the managed app's environment from its terminal.
  // Keep its publisher and runtime registrations in the development control plane.
  env.AGLIT_RUNTIME_MODE = 'development';
  env.AGLIT_IS_PACKAGED = '0';
  const localDevCaPath = configureLocalDevNodeCa({ env });
  if (localDevCaPath) {
    console.log(`[launch-electron] Node HTTPS trusts the local development CA: ${localDevCaPath}`);
  }
}
if (isDevMode && !acquireDevLauncherLock()) {
  process.exit(0);
}
// Local dev must keep the desktop API/remote-access host alive while Vite,
// Wrangler, and Metro continue running. A transient renderer eviction or an
// Electron exit must not leave an apparently healthy dev stack with both
// desktop ports permanently dead. The bounded relaunch window below prevents
// an unbounded crash loop.
const autoRelaunchEnabled = isDevMode && String(env.AGLIT_DEV_AUTO_RELAUNCH || '1').trim() !== '0';

if (!env.AGLIT_RUNTIME_ASSET_VERSION && !env.AGLIT_APP_VERSION) {
  try {
    const desktopPackageJson = require(path.join(__dirname, '..', 'package.json'));
    if (desktopPackageJson?.version) {
      env.AGLIT_RUNTIME_ASSET_VERSION = desktopPackageJson.version;
      env.AGLIT_APP_VERSION = desktopPackageJson.version;
    }
  } catch {
    // Best effort only.
  }
}

if (process.platform === 'darwin' && !isDevMode) {
  const aglitTeamId = '8DVJD3J343';
  const allowNonAglitTeamId = env.AGLIT_SDK_ALLOW_NON_AGLIT_TEAM_ID === '1';
  const configuredTeamId = (env.AGLIT_SDK_ALLOWED_TEAM_ID || '').trim();
  if (!allowNonAglitTeamId) {
    env.AGLIT_SDK_ALLOWED_TEAM_ID = aglitTeamId;
  } else if (!configuredTeamId) {
    env.AGLIT_SDK_ALLOWED_TEAM_ID = aglitTeamId;
  }

  const appName =
    env.AGLIT_DEV_ELECTRON_NAME || (env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)');
  const bundleId =
    env.AGLIT_DEV_BUNDLE_ID ||
    (env.NODE_ENV === 'production' ? 'ai.aglit.desktop' : 'ai.aglit-dev.desktop');
  try {
    if (env.NODE_ENV !== 'production') {
      env.AGLIT_DEV_BUNDLE_ID = bundleId;
    }
    const allowedRaw = env.AGLIT_SDK_ALLOWED_PARENT_IDS || 'ai.aglit.desktop';
    const allowedIds = new Set(
      allowedRaw
        .split(',')
        .map(value => value.trim())
        .filter(Boolean)
    );
    allowedIds.add(bundleId);
    env.AGLIT_SDK_ALLOWED_PARENT_IDS = Array.from(allowedIds).join(',');

    const { distPath, updated } = prepareDevElectronDist({ appName, bundleId });
    if (distPath) {
      electronBin = path.join(distPath, `${appName}.app`, 'Contents', 'MacOS', 'Electron');
      if (updated) {
        console.log(`✅ Prepared Electron app bundle name: ${appName}`);
      }
    }
  } catch (error) {
    console.warn(
      '⚠️ Failed to prepare custom Electron app bundle; continuing with default.',
      error
    );
  }
}

if (isDevMode) {
  try {
    if (process.platform === 'darwin') {
      const appName = env.AGLIT_DEV_ELECTRON_NAME || 'Aglit AI (Dev)';
      const bundleId = env.AGLIT_DEV_BUNDLE_ID || 'ai.aglit-dev.desktop';
      env.AGLIT_DEV_BUNDLE_ID = bundleId;
      const { distPath } = prepareDevElectronDist({ appName, bundleId });
      if (distPath) {
        electronBin = path.join(distPath, 'Electron.app', 'Contents', 'MacOS', 'Electron');
      }
    }
    const result = prepareDevRuntimeEmulationRoot();
    env.AGLIT_RUNTIME_ROOT = result.runtimeRoot;
    env.AGLIT_AI_PATH = result.resourcesRoot;
    console.log(
      `[dev-runtime] ${result.reused ? 'Reusing' : 'Prepared'} packaged-like runtime root: ${result.runtimeRoot}`
    );
    console.log(`[dev-runtime] Using packaged-like resources root: ${result.resourcesRoot}`);
  } catch (error) {
    console.error(
      `❌ Failed to prepare packaged-like runtime emulation root: ${error.message}` +
        '\nRun `pnpm --filter @aglit-ai/desktop-app run build:electron` and retry.'
    );
    process.exit(1);
  }
}

if (!electronBin) {
  try {
    electronBin = require('electron');
  } catch (error) {
    console.error('❌ Unable to resolve Electron binary.', error);
    process.exit(1);
  }
}

let currentChild = null;
let isShuttingDown = false;
let relaunchCount = 0;
let relaunchWindowStartMs = 0;

function resetRelaunchWindowIfNeeded(nowMs) {
  const WINDOW_MS = 30_000;
  if (nowMs - relaunchWindowStartMs > WINDOW_MS) {
    relaunchWindowStartMs = nowMs;
    relaunchCount = 0;
  }
}

function shouldRelaunchNow() {
  if (!autoRelaunchEnabled || isShuttingDown) {
    return false;
  }
  const nowMs = Date.now();
  resetRelaunchWindowIfNeeded(nowMs);
  relaunchCount += 1;
  // Prevent infinite respawn loops if Electron immediately exits repeatedly.
  return relaunchCount <= 5;
}

function spawnElectron() {
  console.log(
    `[launch-electron] Spawning ${electronBin} NODE_ENV=${env.NODE_ENV || ''} ` +
      `SERVER_PORT=${env.SERVER_PORT || ''} REMOTE_ACCESS_SERVER_PORT=${env.REMOTE_ACCESS_SERVER_PORT || ''} ` +
      `AGLIT_SUPERVISED_GENERATION=${env.AGLIT_SUPERVISED_GENERATION || ''} ` +
      `AGLIT_DEPLOY_GENERATION_ID=${env.AGLIT_DEPLOY_GENERATION_ID || ''}`
  );
  currentChild = spawn(electronBin, args, {
    stdio: process.send ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit', env,
  });
  currentChild.on('message', message => {
    if (process.connected) process.send?.(message);
  });
  console.log(`[launch-electron] Spawned Electron pid=${currentChild.pid ?? 'unknown'}`);
  currentChild.on('exit', (code, signal) => {
    console.log(
      `[launch-electron] Electron exited code=${code ?? 'null'} signal=${signal ?? 'null'}`
    );
    if (shouldRelaunchNow()) {
      console.log(
        `🔄 Electron exited in dev (code=${code ?? 'null'}, signal=${signal ?? 'null'}); ` +
          'relaunching for local API/stream continuity...'
      );
      setTimeout(spawnElectron, 500);
      return;
    }
    process.exit(code ?? 0);
  });
}

function shutdown(signal) {
  isShuttingDown = true;
  if (currentChild) {
    currentChild.kill(signal);
  } else {
    process.exit(0);
  }
}

process.on('exit', releaseDevLauncherLock);
process.on('message', message => {
  if (currentChild?.connected) currentChild.send(message);
});

spawnElectron();

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGUSR2', () => shutdown('SIGTERM'));
