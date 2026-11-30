const fs = require('fs');
const { createHash } = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');
const { prepareDevRuntimeEmulationRoot } = require('./prepare-dev-runtime-emulation');
const { resolveElectronMainEntry } = require('./utils/electron-dist-paths');
const { configureLocalDevNodeCa } = require('../../../scripts/dev/local-dev-node-ca');

const devLauncherLockDir = path.join(
  os.tmpdir(),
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
      startedAt: parsed.startedAt,
      controllerPath: parsed.controllerPath,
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

const retainDevLauncherController = controllerPath => {
  const owner = readDevLauncherOwner();
  if (!ownsDevLauncherLock || owner?.pid !== process.pid) {
    throw new Error('Development controller owner lease is unavailable');
  }
  const nextPath = path.join(devLauncherLockDir, `owner-${process.pid}.next.json`);
  try {
    fs.writeFileSync(nextPath, JSON.stringify({ ...owner, controllerPath }));
    fs.renameSync(nextPath, devLauncherOwnerPath);
  } finally {
    try {
      fs.unlinkSync(nextPath);
    } catch {}
  }
};

const acquireDevLauncherLock = () => {
  const watcherId = String(process.env.AGLIT_DEV_ELECTRON_WATCHER_ID || '').trim();
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      fs.mkdirSync(devLauncherLockDir);
      fs.writeFileSync(
        devLauncherOwnerPath,
        JSON.stringify({
          pid: process.pid,
          watcherId,
          startedAt: new Date().toISOString(),
          controllerPath: args[0],
        })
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
  const aglitTeamId = 'JXF6MR68Q8';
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
    let signedResourcesRoot;
    if (process.platform === 'darwin' && env.AGLIT_DESKTOP_VM_DEV_SOURCE_ROOT) {
      electronBin = env.AGLIT_DESKTOP_VM_DEV_EXECUTABLE;
      if (!electronBin) throw new Error('Signed Desktop VM Dev executable required');
      signedResourcesRoot = path.resolve(path.dirname(electronBin), '../Resources');
    } else if (process.platform === 'darwin') {
      const appName = env.AGLIT_DEV_ELECTRON_NAME || 'Aglit AI (Dev)';
      const bundleId = env.AGLIT_DEV_BUNDLE_ID || 'ai.aglit-dev.desktop';
      env.AGLIT_DEV_BUNDLE_ID = bundleId;
      const { distPath } = prepareDevElectronDist({ appName, bundleId });
      if (distPath) {
        electronBin = path.join(distPath, 'Electron.app', 'Contents', 'MacOS', 'Electron');
      }
    }
    const result = prepareDevRuntimeEmulationRoot({ signedResourcesRoot });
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
let pendingGeneration = null;
let pendingControllerReady = null;
let controllerHandoffVersion = 0;
let loadedControllerFingerprint = null;
let startingControllerFingerprint = null;

const fingerprintControllerArtifact = artifactPath => {
  const bytes = fs.readFileSync(artifactPath);
  if (!bytes.length) throw new Error('Controller artifact is empty');
  return createHash('sha256').update(bytes).digest('hex');
};

const readControllerFingerprint = controllerPath => ({
  bootstrap: fingerprintControllerArtifact(controllerPath),
  service: fingerprintControllerArtifact(
    path.join(path.dirname(controllerPath), 'runtime-generation-supervisor.js')
  ),
});

const sendToWatcher = message => {
  if (process.connected) process.send?.(message);
};

// The watcher owns immutable builds; the launcher owns which controller is
// restarted. Keep that pointer in step with a successful runtime replacement.
const prepareControllerReplacement = request => {
  if (!isDevMode || !autoRelaunchEnabled || pendingGeneration || pendingControllerReady) {
    throw new Error('Development controller replacement is unavailable or already pending');
  }
  const entryPath = fs.realpathSync(request.entryPath);
  const controllerPath = fs.realpathSync(
    path.join(path.dirname(entryPath), 'runtime-supervisor.js')
  );
  const generationRoot = path.resolve(path.dirname(args[0]), '../../..');
  const relative = path.relative(generationRoot, controllerPath);
  if (
    path.basename(entryPath) !== 'main.js' ||
    !relative ||
    relative.startsWith('..') ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Replacement controller must belong to the existing development build root');
  }
  const bootstrap = fingerprintControllerArtifact(controllerPath);
  if (!loadedControllerFingerprint || bootstrap !== loadedControllerFingerprint.bootstrap) {
    throw new Error(
      'Electron owner bootstrap changed; in-process controller adoption is unavailable'
    );
  }
  const modulePath = fs.realpathSync(
    path.join(path.dirname(controllerPath), 'runtime-generation-supervisor.js')
  );
  if (path.dirname(modulePath) !== path.dirname(controllerPath)) {
    throw new Error('Controller service must belong to the selected immutable build');
  }
  const service = fingerprintControllerArtifact(modulePath);
  return {
    id: request.id,
    controllerPath,
    fingerprint: { bootstrap, service },
    changed: service !== loadedControllerFingerprint.service,
  };
};

const handleControllerMessage = async (child, message) => {
  if (child !== currentChild) return;
  if (message?.type === 'development-supervisor-ready') {
    controllerHandoffVersion = Number(message.developmentControllerHandoffVersion) || 0;
    loadedControllerFingerprint = startingControllerFingerprint;
  }
  if (
    message?.type === 'development-controller-result' &&
    message.id === pendingControllerReady?.request.id
  ) {
    const completed = pendingControllerReady;
    pendingControllerReady = null;
    if (message.success !== true) {
      pendingGeneration = null;
      try {
        retainDevLauncherController(completed.priorControllerPath);
      } catch (error) {
        console.warn(`[launch-electron] Could not restore controller retention: ${error.message}`);
      }
      sendToWatcher({
        type: 'development-generation-result',
        id: completed.request.id,
        success: false,
        error: message.error || 'Controller handoff failed',
      });
      return;
    }
    loadedControllerFingerprint = completed.fingerprint;
    args[0] = completed.controllerPath;
    env.AGLIT_ELECTRON_DIST_DIR = path.resolve(path.dirname(args[0]), '../..');
    if (!child.connected) {
      pendingGeneration = null;
      sendToWatcher({
        type: 'development-generation-result',
        id: completed.request.id,
        success: false,
        error: 'Controller disconnected before runtime replacement',
      });
      return;
    }
    try {
      child.send(completed.request, error => {
        if (!error || pendingGeneration?.id !== completed.request.id) return;
        pendingGeneration = null;
        sendToWatcher({
          type: 'development-generation-result',
          id: completed.request.id,
          success: false,
          error: error.message,
        });
      });
    } catch (error) {
      pendingGeneration = null;
      sendToWatcher({
        type: 'development-generation-result',
        id: completed.request.id,
        success: false,
        error: error.message,
      });
    }
    return;
  }
  if (message?.type === 'development-controller-result') return;
  if (message?.type !== 'development-generation-result' || message.id !== pendingGeneration?.id) {
    sendToWatcher(message);
    return;
  }
  if (pendingControllerReady) return;
  const replacement = pendingGeneration;
  pendingGeneration = null;
  if (message.success === false) {
    sendToWatcher(message);
    return;
  }
  // Never relaunch the old controller after its build becomes retirement-eligible.
  args[0] = replacement.controllerPath;
  env.AGLIT_ELECTRON_DIST_DIR = path.resolve(path.dirname(args[0]), '../..');
  sendToWatcher(message);
};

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
  // Capture what this exact child will load before spawning. Acknowledged hashes
  // survive retirement of an old build; comparison must not reopen deleted files.
  startingControllerFingerprint =
    isDevMode && path.basename(args[0] || '') === 'runtime-supervisor.js'
      ? readControllerFingerprint(args[0])
      : null;
  console.log(
    `[launch-electron] Spawning ${electronBin} NODE_ENV=${env.NODE_ENV || ''} ` +
      `SERVER_PORT=${env.SERVER_PORT || ''} REMOTE_ACCESS_SERVER_PORT=${env.REMOTE_ACCESS_SERVER_PORT || ''} ` +
      `AGLIT_SUPERVISED_GENERATION=${env.AGLIT_SUPERVISED_GENERATION || ''} ` +
      `AGLIT_DEPLOY_GENERATION_ID=${env.AGLIT_DEPLOY_GENERATION_ID || ''}`
  );
  currentChild = spawn(electronBin, args, {
    stdio: process.send ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
    env,
  });
  const child = currentChild;
  child.on('message', message => {
    void handleControllerMessage(child, message).catch(error => {
      console.error(`[launch-electron] Controller handoff failed: ${error.message}`);
    });
  });
  console.log(`[launch-electron] Spawned Electron pid=${currentChild.pid ?? 'unknown'}`);
  currentChild.on('exit', (code, signal) => {
    controllerHandoffVersion = 0;
    pendingControllerReady = null;
    if (pendingGeneration) {
      sendToWatcher({
        type: 'development-generation-result',
        id: pendingGeneration.id,
        success: false,
        error: 'Controller exited before runtime replacement was acknowledged',
      });
      pendingGeneration = null;
    }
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
  if (message?.type === 'replace-development-generation') {
    try {
      if (!currentChild?.connected) throw new Error('Development controller is disconnected');
      const replacement = prepareControllerReplacement(message);
      pendingGeneration = replacement;
      if (replacement.changed) {
        if (controllerHandoffVersion < 1) {
          throw new Error('Controller does not support publisher-preserving standby handoff');
        }
        pendingControllerReady = {
          request: message,
          controllerPath: replacement.controllerPath,
          fingerprint: replacement.fingerprint,
          priorControllerPath: args[0],
        };
        retainDevLauncherController(replacement.controllerPath);
        currentChild.send(
          {
            type: 'replace-development-controller',
            id: message.id,
            entryPath: replacement.controllerPath,
          },
          error => {
            if (error && pendingControllerReady?.request.id === message.id) {
              pendingControllerReady = null;
              pendingGeneration = null;
              sendToWatcher({
                type: 'development-generation-result',
                id: message.id,
                success: false,
                error: error.message,
              });
            }
          }
        );
        return;
      }
    } catch (error) {
      pendingControllerReady = null;
      pendingGeneration = null;
      sendToWatcher({
        type: 'development-generation-result',
        id: message.id,
        success: false,
        error: error.message,
      });
      return;
    }
  }
  if (currentChild?.connected)
    currentChild.send(message, error => {
      if (error && message?.id === pendingGeneration?.id) {
        pendingGeneration = null;
        sendToWatcher({
          type: 'development-generation-result',
          id: message.id,
          success: false,
          error: error.message,
        });
      }
    });
});

spawnElectron();

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGUSR2', () => shutdown('SIGTERM'));
