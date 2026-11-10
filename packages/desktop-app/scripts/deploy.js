#!/usr/bin/env node

/**
 * Deployment script for desktop app
 * Builds installers and creates draft GitHub releases
 */

const { execFileSync, execSync, spawn, spawnSync } = require('child_process');
const crypto = require('crypto');


const fs = require('fs');
const path = require('path');
const os = require('os');
const desktopEnvironment = require('../../../scripts/deploy/package-build-receipt.cjs').selectedEnvironment('desktop-app');
const macProductName = desktopEnvironment?.productName || 'Aglit AI';
const macArtifactStem = desktopEnvironment ? 'Aglit.' + desktopEnvironment.environment : 'Aglit.AI';
const { hasReleaseArtifacts } = require('../../../scripts/deploy/release-artifact-retention.cjs');
const { runDeployStartupCleanup } = require('../../../scripts/deploy/deploy-startup-cleanup.cjs');

const {
  assertGeneratedOutputsExcludedFromGit,
  knownDeployDeveloperCaches,
} = require('./utils/generated-output-git-guard.cjs');


const {
  prepareManagedMacSigningKeychain,
  runSecurityTool,
} = require('./utils/managed-macos-signing-keychain');


function lowerDeployProcessPriority() {
  if (process.env.AGLIT_DEPLOY_LOWER_PRIORITY !== '1') {
    return;
  }
  try {
    const currentPriority = os.getPriority(process.pid);
    const deployPriority = Math.max(currentPriority, 10);
    if (currentPriority < deployPriority) {
      os.setPriority(process.pid, deployPriority);
    }
    console.log(`[Deploy] Running build/deploy process at nice +${deployPriority}.`);
  } catch (error) {
    console.warn(
      '[Deploy] Unable to lower build/deploy process priority:',
      error?.message || error
    );
  }
}

lowerDeployProcessPriority();


function shouldLowerDeployCommandPriority() {
  return process.env.AGLIT_DEPLOY_LOWER_PRIORITY === '1' && process.platform !== 'win32';
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function lowerPriorityCommand(command) {
  if (!shouldLowerDeployCommandPriority()) {
    return command;
  }

  if (process.env.AGLIT_DEPLOY_CPU_GOVERNOR === '1') {
    const governorScript = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      'scripts',
      'dev',
      'low-resource-run.js'
    );
    return `node ${shellQuote(governorScript)} -- sh -c ${shellQuote(command)}`;
  }

  if (process.platform === 'darwin') {
    // The deploy process is already demoted once by lowerDeployProcessPriority(), and the managed
    // lease keeps the whole process group at the intended absolute nice value. Descendants inherit
    // that priority. Wrapping every command in `taskpolicy -b nice -n 10` compounded nice +10 into
    // +20 and put filesystem work into Darwin background I/O: under a live desktop stream, a 47 MB
    // local copy fell below 100 KB/s and a four-second SWC build took several minutes. Keep the CPU
    // demotion, but do not starve the deploy's disk operations or add a second nice increment.
    return command;
  }
  return `sh -c ${shellQuote(command)}`;
}

function deployCommandEnv(env = process.env) {
  const nextEnv = { ...env };
  const oldSpaceMb = Number.parseInt(
    String(
      process.env.AGLIT_DEPLOY_NODE_OLD_SPACE_MB || nextEnv.AGLIT_DEPLOY_NODE_OLD_SPACE_MB || ''
    ),
    10
  );
  if (Number.isFinite(oldSpaceMb) && oldSpaceMb > 0) {
    const nodeOptions = String(nextEnv.NODE_OPTIONS || '');
    if (!nodeOptions.includes('--max-old-space-size=')) {
      nextEnv.NODE_OPTIONS = `${nodeOptions} --max-old-space-size=${oldSpaceMb}`.trim();
    }
  }
  if (process.env.AGLIT_DEPLOY_LOWER_PRIORITY !== '1') {
    return nextEnv;
  }
  return {
    ...nextEnv,
    NX_DAEMON: nextEnv.NX_DAEMON || 'false',
  };
}


function parseDeployNumber(value, fallback) {
  const parsed = Number.parseFloat(String(value ?? '').trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sleepSync(ms) {
  if (!Number.isFinite(ms) || ms <= 0) {
    return;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.floor(ms));
}

function getHostPressureSnapshot() {
  const cpuCount = Math.max(1, os.cpus().length);
  return {
    loadRatio: os.loadavg()[0] / cpuCount,
  };
}

function waitForSafeHostPressure(commandLabel) {
  if (process.env.AGLIT_DEPLOY_HOST_PRESSURE_GUARD !== '1') {
    return;
  }

  const maxLoadRatio = parseDeployNumber(process.env.AGLIT_DEPLOY_HOST_PRESSURE_LOAD_RATIO, 0.75);
  const maxWaitMs = Math.max(
    0,
    Math.floor(parseDeployNumber(process.env.AGLIT_DEPLOY_HOST_PRESSURE_MAX_WAIT_MS, 8 * 60 * 1000))
  );
  const pollMs = Math.max(
    1000,
    Math.floor(parseDeployNumber(process.env.AGLIT_DEPLOY_HOST_PRESSURE_POLL_MS, 5000))
  );

  const startedAt = Date.now();
  let lastLogAt = 0;
  while (true) {
    const snapshot = getHostPressureSnapshot();
    const loadOk = snapshot.loadRatio <= maxLoadRatio;
    if (loadOk) {
      return;
    }

    const elapsedMs = Date.now() - startedAt;
    const reason = `load=${snapshot.loadRatio.toFixed(2)}x/${maxLoadRatio.toFixed(2)}x`;
    if (elapsedMs >= maxWaitMs) {
      throw new Error(
        `Refusing to start deploy command because host pressure stayed high for ${(
          elapsedMs / 1000
        ).toFixed(
          1
        )}s before ${commandLabel}: ${reason}. Wait for the machine to settle or set AGLIT_DEPLOY_HOST_PRESSURE_GUARD=0 for an intentional override.`
      );
    }

    if (Date.now() - lastLogAt > 30000) {
      warn(`Waiting before deploy command due to host pressure (${reason}): ${commandLabel}`);
      lastLogAt = Date.now();
    }
    sleepSync(Math.min(pollMs, maxWaitMs - elapsedMs));
  }
}

function terminateDeployChildren(signal = 'TERM') {
  if (process.platform === 'win32') {
    return;
  }
  try {
    spawnSync('pkill', [`-${signal}`, '-P', String(process.pid)], { stdio: 'ignore' });
  } catch {}
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    terminateDeployChildren(signal.replace(/^SIG/, ''));
    process.exit(128 + (os.constants.signals?.[signal] || 1));
  });
}

// Configuration


const DEFAULT_RUNTIME_MODELS_ARCHIVE_NAME = 'dist-models.tar.gz';


const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const DESKTOP_APP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.join(__dirname, '..', '..', '..');


const DEFAULT_DEPLOY_WORKSPACE_DIR = path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai');
// Keep build state per checkout even when a capsule selects explicit outputs.
// Separate immutable build outputs do not require a machine-wide rollout lock.
const ISOLATED_BUILD_WORKSPACE = !normalizeOptionalString(process.env.AGLIT_DEPLOY_WORK_DIR) &&
  (process.argv.includes('--build-only') || process.argv.includes('--local-only'));
const CHECKOUT_BUILD_WORKSPACE_DIR = path.join(DEFAULT_DEPLOY_WORKSPACE_DIR, 'build-workspaces',
  crypto.createHash('sha256').update(fs.realpathSync(REPO_ROOT)).digest('hex'));
const DEFAULT_COMMAND_WORKSPACE_DIR = ISOLATED_BUILD_WORKSPACE
  ? CHECKOUT_BUILD_WORKSPACE_DIR : DEFAULT_DEPLOY_WORKSPACE_DIR;
const REPO_GENERATED_ARTIFACT_DIRS = [
  path.join(REPO_ROOT, '.deploy-state'),
  path.join(REPO_ROOT, '.deploy-locks'),
  path.join(REPO_ROOT, '.deploy-logs'),
  path.join(REPO_ROOT, 'release'),
  path.join(REPO_ROOT, 'packages', 'public-api', 'remote-access-dist'),
  path.join(REPO_ROOT, '.wrangler'),
];

function canWriteWithinDir(baseDir) {
  const probeDir = path.join(
    baseDir,
    `.deploy-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
  try {
    fs.mkdirSync(probeDir, { recursive: true });
    fs.rmSync(probeDir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function resolveDeployWorkspaceDir() {
  const override = normalizeOptionalString(process.env.AGLIT_DEPLOY_WORK_DIR);
  if (override) {
    const resolvedOverride = path.isAbsolute(override)
      ? override
      : path.resolve(REPO_ROOT, override);
    if (!canWriteWithinDir(resolvedOverride)) {
      throw new Error(
        `AGLIT_DEPLOY_WORK_DIR is not writable: ${resolvedOverride}. Set it to a writable path.`
      );
    }
    return resolvedOverride;
  }

  if (canWriteWithinDir(DEFAULT_COMMAND_WORKSPACE_DIR)) {
    return DEFAULT_COMMAND_WORKSPACE_DIR;
  }

  if (canWriteWithinDir(REPO_ROOT)) {
    console.warn(
      `Unable to use external deploy work dir ${DEFAULT_COMMAND_WORKSPACE_DIR}; falling back to repo root.`
    );
    return REPO_ROOT;
  }

  console.warn(
    `Unable to use external deploy work dir ${DEFAULT_COMMAND_WORKSPACE_DIR} or repo root; falling back to desktop package dir.`
  );
  return DESKTOP_APP_DIR;
}

function markNeverIndex(dir, { create = true } = {}) {
  try {
    if (!create && !fs.existsSync(dir)) {
      return;
    }
    if (create) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(
      path.join(dir, '.metadata_never_index'),
      'Aglit deploy/generated artifacts are intentionally excluded from Spotlight indexing.\n',
      'utf8'
    );
  } catch (error) {
    warn(`Unable to write Spotlight exclusion marker for ${dir}: ${error.message}`);
  }
}

function checkGeneratedOutputGitSafety() {
  const generatedRoots = [REPO_ROOT, DESKTOP_APP_DIR].includes(DEPLOY_WORKSPACE_DIR)
    ? [DEPLOY_STATE_DIR, DEPLOY_LOG_DIR, DEPLOY_LOCK_DIR, getReleaseDir()]
    : [DEPLOY_WORKSPACE_DIR];
  const snapshotChecks = [
    ...assertGeneratedOutputsExcludedFromGit(generatedRoots),
    ...assertGeneratedOutputsExcludedFromGit(knownDeployDeveloperCaches(os.homedir()), {
      category: 'developer-cache',
    }),
  ];
  for (const { output, gitRoot } of snapshotChecks) {
    log(`Generated deploy output is excluded from Git snapshots: ${output} (Git root ${gitRoot}).`);
  }
  return snapshotChecks;
}

function prepareDeployWorkspaceDirs() {
  checkGeneratedOutputGitSafety();
  markNeverIndex(DEPLOY_WORKSPACE_DIR);
  markNeverIndex(DEPLOY_LOCK_DIR);
  markNeverIndex(DEPLOY_STATE_DIR);
  markNeverIndex(DEPLOY_LOG_DIR);
  markNeverIndex(getReleaseDir());
  for (const dir of REPO_GENERATED_ARTIFACT_DIRS) {
    markNeverIndex(dir, { create: false });
  }
}

const DEPLOY_WORKSPACE_DIR = resolveDeployWorkspaceDir();
const DEPLOY_LOCK_DIR = path.join(DEPLOY_WORKSPACE_DIR, '.deploy-locks');
// Public-only recovery ships through the public-api lease below. It must not wait
// behind an unrelated managed desktop rollout that can spend minutes on guest handoff.
const DEPLOY_LOCK_FAMILY = process.argv.includes('--managed-public-api-only')
  ? 'public-api'
  : 'desktop-app';
const DEPLOY_LOCK_PATH = path.join(
  DEPLOY_LOCK_DIR,
  `${DEPLOY_LOCK_FAMILY}-deploy-${process.platform}.lock`
);
const SHARED_DEPLOY_LOCK_PATH = path.join(DEFAULT_DEPLOY_WORKSPACE_DIR, '.deploy-locks',
  `${DEPLOY_LOCK_FAMILY}-deploy-${process.platform}.lock`);
const CHECKOUT_BUILD_LOCK_PATH = path.join(CHECKOUT_BUILD_WORKSPACE_DIR, '.deploy-locks',
  `${DEPLOY_LOCK_FAMILY}-deploy-${process.platform}.lock`);
const DEPLOY_STATE_DIR = path.join(DEPLOY_WORKSPACE_DIR, '.deploy-state');
const SKIP_POSTDEPLOY_MARKER_PATH = path.join(DEPLOY_STATE_DIR, 'skip-postdeploy.json');
const NX_DESKTOP_PROJECT = '@aglit-ai/desktop-app';


const MANAGED_DESKTOP_TARGET_RULES = {
  'typecheck-ui': [
    'packages/runtime-ui/',
    'packages/desktop-app/src/',
    'packages/desktop-app/index.html',
    'packages/desktop-app/preview-capture.html',
    'packages/desktop-app/vite.config.',
    'packages/chrome-extension/',
  'packages/shared-ui/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'build-ui': [
    'packages/runtime-ui/',
    'packages/desktop-app/src/',
    'packages/desktop-app/index.html',
    'packages/desktop-app/preview-capture.html',
    'packages/desktop-app/vite.config.',
    'packages/shared-ui/',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'typecheck-electron': [
    'packages/desktop-app/api/',
    'packages/desktop-app/electron/',
    'packages/desktop-app/tsconfig.electron.json',
    'packages/desktop-app/api/tsconfig.json',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'build-api': [
    'packages/desktop-app/api/',
    'packages/desktop-app/shared/',
    'packages/desktop-app/api/tsconfig.json',
    'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
    'packages/desktop-app/scripts/write-build-info.js',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'build-electron': [
    'packages/desktop-app/api/',
    'packages/desktop-app/electron/',
    'packages/desktop-app/shared/',
    'packages/desktop-app/tsconfig.electron.json',
    'packages/desktop-app/api/tsconfig.json',
    'packages/desktop-app/scripts/build-electron-main.js',
    'packages/desktop-app/scripts/utils/desktop-managed-data.cjs',
    'packages/desktop-app/scripts/write-build-info.js',
    'packages/public-api-client/',
    'packages/crypto/',
    'packages/types/',
  ],
  'prepare-runtime': [
    'packages/desktop-app/api/src/standalone/',
    'packages/desktop-app/scripts/bundle-node.js',
    'packages/desktop-app/scripts/build-mcp-stdio-server.js',
    'packages/desktop-app/scripts/sync-runtime-scripts.js',
    'packages/desktop-app/resources/',
  ],
  'build-screen-capture-helper': [
    'packages/desktop-app/native/screen-capture-helper/',
    'packages/desktop-app/scripts/build-screen-capture-helper.js',
  ],
  'build-windows-input-helper': [
    'packages/desktop-app/native/windows-input-helper/',
    'packages/desktop-app/scripts/build-windows-input-helper.js',
  ],
  'sync-interfaces': ['scripts/sync/', 'packages/desktop-app/api/src/'],
};


function resolveDeployLogDir() {
  const override = (process.env.AGLIT_DEPLOY_LOG_DIR || '').trim();
  if (override) {
    return path.isAbsolute(override) ? override : path.resolve(DEPLOY_WORKSPACE_DIR, override);
  }

  return process.platform === 'win32'
    ? path.join(process.env.APPDATA || os.homedir(), 'Aglit AI (Dev)', 'logs')
    : path.join(os.homedir(), 'Library', 'Logs', '@aglit-ai', 'desktop-app');
}

// Deploy log file path. Best-effort only: if we can't write to the OS log dir
// (common in sandboxed/CI environments), fall back to a repo-local path and
// never fail the deploy just because logging is unavailable.
let DEPLOY_LOG_DIR = resolveDeployLogDir();
let DEPLOY_LOG_PATH = path.join(DEPLOY_LOG_DIR, 'deploy.log');
let FILE_LOGGING_DISABLED = false;
let DEPLOY_LOCK_HELD = false;
let DEPLOY_LOCK_HEARTBEAT_TIMER = null;
let DEPLOY_LOCK_SIGNAL_HANDLERS_REGISTERED = false;


function setFallbackDeployLogDir(reason) {
  // Keep it deterministic and inside the repo so it's writable in restricted environments.
  const fallbackDir = path.join(DEPLOY_WORKSPACE_DIR, '.deploy-logs');
  if (DEPLOY_LOG_DIR === fallbackDir) {
    return;
  }

  DEPLOY_LOG_DIR = fallbackDir;
  DEPLOY_LOG_PATH = path.join(DEPLOY_LOG_DIR, 'deploy.log');

  try {
    fs.mkdirSync(DEPLOY_LOG_DIR, { recursive: true });
    const timestamp = new Date().toISOString();
    fs.appendFileSync(
      DEPLOY_LOG_PATH,
      `[${timestamp}] [WARN] Falling back to repo-local deploy log dir (${reason}).\n`
    );
  } catch {
    FILE_LOGGING_DISABLED = true;
  }
}
let ACTIVE_RELEASE_DIR = null;


function resolveReleaseDir() {
  const override = (process.env.AGLIT_RELEASE_DIR || '').trim();
  if (!override) {
    return path.join(DEPLOY_WORKSPACE_DIR, 'release');
  }
  return path.isAbsolute(override) ? override : path.resolve(DEPLOY_WORKSPACE_DIR, override);
}

function getReleaseDir() {
  if (!ACTIVE_RELEASE_DIR) {
    ACTIVE_RELEASE_DIR = resolveReleaseDir();
  }
  return ACTIVE_RELEASE_DIR;
}


function setReleaseDir(dir) {
  ACTIVE_RELEASE_DIR = dir;
  process.env.AGLIT_RELEASE_DIR = dir;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}


function processExists(pid) {
  if (!isPositiveInteger(pid)) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but we cannot signal it.
    return error && error.code === 'EPERM';
  }
}

function readDeployLock(lockPath = DEPLOY_LOCK_PATH) {
  if (!fs.existsSync(lockPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeDeployLock(lockData, { exclusive = false } = {}) {
  fs.mkdirSync(DEPLOY_LOCK_DIR, { recursive: true });
  fs.writeFileSync(DEPLOY_LOCK_PATH, JSON.stringify(lockData, null, 2) + '\n', {
    encoding: 'utf8', flag: exclusive ? 'wx' : 'w',
  });
}

function releaseDeployLock() {
  if (DEPLOY_LOCK_HEARTBEAT_TIMER) {
    clearInterval(DEPLOY_LOCK_HEARTBEAT_TIMER);
    DEPLOY_LOCK_HEARTBEAT_TIMER = null;
  }
  if (!DEPLOY_LOCK_HELD) {
    return;
  }

  try {
    const current = readDeployLock();
    if (!current || current.pid === process.pid) {
      fs.rmSync(DEPLOY_LOCK_PATH, { force: true });
    }
  } catch {}
  DEPLOY_LOCK_HELD = false;
}

function clearSkipPostdeployMarker() {
  try {
    fs.rmSync(SKIP_POSTDEPLOY_MARKER_PATH, { force: true });
  } catch {}
}


function startDeployLockHeartbeat() {
  if (!DEPLOY_LOCK_HELD || DEPLOY_LOCK_HEARTBEAT_TIMER) {
    return;
  }

  DEPLOY_LOCK_HEARTBEAT_TIMER = setInterval(() => {
    try {
      const current = readDeployLock();
      if (!current || current.pid !== process.pid) {
        return;
      }
      writeDeployLock({
        ...current,
        heartbeatAt: new Date().toISOString(),
      });
    } catch {}
  }, 15000);
}

function registerDeployLockSignalHandlers() {
  if (DEPLOY_LOCK_SIGNAL_HANDLERS_REGISTERED) {
    return;
  }
  DEPLOY_LOCK_SIGNAL_HANDLERS_REGISTERED = true;

  process.on('exit', () => {
    releaseDeployLock();
  });

  const terminate = signal => {
    error(`Received ${signal}. Releasing deploy lock and exiting.`);
    releaseDeployLock();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };

  process.on('SIGINT', () => terminate('SIGINT'));
  process.on('SIGTERM', () => terminate('SIGTERM'));
}

// This short synchronous guard serializes stale removal and exclusive creation
// among updated deploy entrypoints. Legacy versions do not honor it: one release
// owner remains required. An interrupted/unknown guard fails closed; age alone
// never authorizes removing it.
function tryAcquireDeployLock() {
  // Build and rollout check each other's same-checkout ownership under one
  // synchronous guard. Independent builds hold only their own workspace lock.
  const defaultWorkspace = !normalizeOptionalString(process.env.AGLIT_DEPLOY_WORK_DIR);
  const guardPath = `${defaultWorkspace ? SHARED_DEPLOY_LOCK_PATH : DEPLOY_LOCK_PATH}.acquire`;
  const guardOwnerPath = path.join(guardPath, `${process.pid}-${crypto.randomUUID()}.owner`);
  let wroteGuardOwner = false;
  fs.mkdirSync(DEPLOY_LOCK_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(guardPath), { recursive: true });
  try {
    fs.mkdirSync(guardPath);
  } catch (guardError) {
    if (guardError?.code === 'EEXIST') return { waiting: 'initializing acquisition guard' };
    throw guardError;
  }
  try {
    fs.writeFileSync(guardOwnerPath, '', { flag: 'wx' });
    wroteGuardOwner = true;
    if (defaultWorkspace) {
      const otherPath = ISOLATED_BUILD_WORKSPACE ? SHARED_DEPLOY_LOCK_PATH : CHECKOUT_BUILD_LOCK_PATH;
      if (otherPath !== DEPLOY_LOCK_PATH) {
        const other = readDeployLock(otherPath);
        if (!other && fs.existsSync(otherPath)) return { waiting: 'unverified checkout build ownership' };
        if (other && (!isPositiveInteger(Number(other.pid)) || !normalizeOptionalString(other.token) ||
            !Number.isFinite(Date.parse(other.startedAt || '')))) {
          return { waiting: 'unverified checkout build ownership' };
        }
        if (other && processExists(Number(other.pid))) {
          const joinedParent = other.pid === process.ppid && other.token &&
            other.token === normalizeOptionalString(process.env.AGLIT_DEPLOY_LOCK_TOKEN);
          if (!joinedParent) {
            if (other.hostname !== os.hostname() || typeof other.cwd !== 'string' || !path.isAbsolute(other.cwd)) {
              return { waiting: 'unverified checkout build ownership' };
            }
            // Older records lack sourceRoot and their cwd may be outside the
            // checkout. Preserve that live owner until it settles.
            if (other.sourceRoot !== undefined &&
                (typeof other.sourceRoot !== 'string' || !path.isAbsolute(other.sourceRoot))) {
              return { waiting: 'unverified checkout build ownership' };
            }
            if (!ISOLATED_BUILD_WORKSPACE || other.sourceRoot === undefined ||
                fs.realpathSync(other.sourceRoot) === fs.realpathSync(REPO_ROOT)) {
              return { waiting: `live build in this checkout pid=${other.pid}` };
            }
          }
        }
      }
    }
    const existingLock = readDeployLock();
    if (!existingLock && fs.existsSync(DEPLOY_LOCK_PATH)) {
      return { waiting: 'initializing or unreadable deploy lock' };
    }
    if (existingLock) {
      const lockPid = Number(existingLock.pid);
      if (!isPositiveInteger(lockPid) || !normalizeOptionalString(existingLock.token) ||
          existingLock.hostname !== os.hostname() ||
          !Number.isFinite(Date.parse(existingLock.startedAt || ''))) {
        return { waiting: 'unverified deploy ownership' };
      }
      const inheritedLockToken = normalizeOptionalString(process.env.AGLIT_DEPLOY_LOCK_TOKEN);
      if (inheritedLockToken && existingLock.token === inheritedLockToken &&
          lockPid === process.ppid && processExists(lockPid)) {
        log(`Joined parent deploy lock owned by pid=${lockPid}.`);
        return { acquired: true };
      }
      // Heavy work can finish before external rollout polling. A stale heartbeat
      // never licenses stealing a live deployment, including explicit force flags.
      if (processExists(lockPid)) return { waiting: `live deploy owner pid=${lockPid}` };
      const currentLock = readDeployLock();
      if (!currentLock || currentLock.pid !== existingLock.pid ||
          currentLock.token !== existingLock.token ||
          currentLock.startedAt !== existingLock.startedAt ||
          processExists(Number(currentLock.pid))) {
        return { waiting: 'changed deploy ownership' };
      }
      log(`Removing dead-owner deploy lock: ${DEPLOY_LOCK_PATH}`);
      fs.unlinkSync(DEPLOY_LOCK_PATH);
    }
    const lockToken = crypto.randomUUID();
    try {
      writeDeployLock({
        pid: process.pid,
        token: lockToken,
        platform: process.platform,
        hostname: os.hostname(),
        cwd: process.cwd(),
        sourceRoot: fs.realpathSync(REPO_ROOT),
        command: process.argv.join(' '),
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      }, { exclusive: true });
    } catch (lockError) {
      if (lockError?.code === 'EEXIST') return { waiting: 'competing deploy ownership' };
      throw lockError;
    }
    process.env.AGLIT_DEPLOY_LOCK_TOKEN = lockToken;
    DEPLOY_LOCK_HELD = true;
    startDeployLockHeartbeat();
    log(`Acquired deploy lock: ${DEPLOY_LOCK_PATH}`);
    return { acquired: true };
  } finally {
    if (wroteGuardOwner) {
      try {
        // Only this unique owner's successful unlink licenses removing the empty
        // directory. An ENOENT loser must never remove a replacement guard.
        fs.unlinkSync(guardOwnerPath);
        fs.rmdirSync(guardPath);
      } catch {}
    }
  }
}

async function acquireDeployLock() {
  const configuredWaitMs = Number(process.env.AGLIT_DEPLOY_LOCK_WAIT_MS ?? 7200000);
  if (!Number.isSafeInteger(configuredWaitMs) || configuredWaitMs < 0 || configuredWaitMs > 7200000) {
    throw new Error('AGLIT_DEPLOY_LOCK_WAIT_MS must be an integer from 0 to 7200000.');
  }
  // This protects shared outputs or a live rollout, never independent builds.
  // Zero fails immediately when occupied. Signal handlers precede the wait.
  const deadline = Date.now() + configuredWaitMs;
  let reportedOwner = '';
  for (;;) {
    const result = tryAcquireDeployLock();
    if (result.acquired) return;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${result.waiting}; existing ownership was preserved.`);
    }
    if (result.waiting !== reportedOwner) {
      log(`Waiting for ${result.waiting} (bounded wait ${configuredWaitMs}ms).`);
      reportedOwner = result.waiting;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1000, Math.max(1, deadline - Date.now()))));
  }
}

// Ensure log directory exists
function ensureLogDir() {
  if (FILE_LOGGING_DISABLED) {
    return;
  }
  if (!fs.existsSync(DEPLOY_LOG_DIR)) {
    try {
      fs.mkdirSync(DEPLOY_LOG_DIR, { recursive: true });
    } catch (error) {
      setFallbackDeployLogDir(
        `cannot create log dir ${quote(DEPLOY_LOG_DIR)} (${error?.code || 'unknown'})`
      );
    }
  }
}

// Deploy commands serialize through the existing deploy lease. Bound both raw
// command output and formatted diagnostics in the same three 8 MiB segments.
const DEPLOY_LOG_SEGMENT_BYTES = 8 * 1024 * 1024;
function appendDeployLog(message) {
  const targets = [DEPLOY_LOG_PATH, DEPLOY_LOG_PATH + '.1', DEPLOY_LOG_PATH + '.2'];
  for (const target of targets) {
    let fd;
    try {
      const named = fs.lstatSync(target);
      if (!named.isFile() || named.isSymbolicLink()) throw new Error('Regular deploy log required');
      fd = fs.openSync(target, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0));
      const held = fs.fstatSync(fd);
      if (held.dev !== named.dev || held.ino !== named.ino || !held.isFile() || held.nlink !== 1 ||
          (typeof process.getuid === 'function' && held.uid !== process.getuid())) {
        throw new Error('Owned regular deploy log required');
      }
      if (held.size > DEPLOY_LOG_SEGMENT_BYTES) {
        const tail = Buffer.alloc(DEPLOY_LOG_SEGMENT_BYTES);
        const count = fs.readSync(fd, tail, 0, tail.length, held.size - tail.length);
        fs.ftruncateSync(fd, 0);
        fs.writeSync(fd, tail, 0, count, 0);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  let chunk = Buffer.isBuffer(message) ? message : Buffer.from(String(message));
  if (chunk.length > DEPLOY_LOG_SEGMENT_BYTES) chunk = chunk.subarray(-DEPLOY_LOG_SEGMENT_BYTES);
  const currentBytes = fs.existsSync(DEPLOY_LOG_PATH) ? fs.statSync(DEPLOY_LOG_PATH).size : 0;
  if (currentBytes + chunk.length > DEPLOY_LOG_SEGMENT_BYTES) {
    fs.rmSync(targets[2], { force: true });
    if (fs.existsSync(targets[1])) fs.renameSync(targets[1], targets[2]);
    if (fs.existsSync(targets[0])) fs.renameSync(targets[0], targets[1]);
  }
  fs.appendFileSync(DEPLOY_LOG_PATH, chunk, { mode: 0o600 });
}

function logToFile(message) {
  if (FILE_LOGGING_DISABLED) {
    return;
  }

  ensureLogDir();
  const timestamp = new Date().toISOString();
  const logLine = `[${timestamp}] ${message}\n`;
  try {
    appendDeployLog(logLine);
  } catch (error) {
    setFallbackDeployLogDir(
      `cannot append to ${quote(DEPLOY_LOG_PATH)} (${error?.code || 'unknown'})`
    );
    if (FILE_LOGGING_DISABLED) {
      return;
    }
    try {
      appendDeployLog(logLine);
    } catch {
      FILE_LOGGING_DISABLED = true;
    }
  }
}

function timestamp() {
  return new Date().toISOString();
}

function logLine(message) {
  console.log(`[${timestamp()}] ${message}`);
}

function logRawToFile(message) {
  if (FILE_LOGGING_DISABLED) {
    return;
  }

  ensureLogDir();
  try {
    appendDeployLog(message);
  } catch (error) {
    setFallbackDeployLogDir(
      `cannot append raw to ${quote(DEPLOY_LOG_PATH)} (${error?.code || 'unknown'})`
    );
    if (FILE_LOGGING_DISABLED) {
      return;
    }
    try {
      appendDeployLog(message);
    } catch {
      FILE_LOGGING_DISABLED = true;
    }
  }
}

function log(message) {
  logLine(`🚀 [Deploy] ${message}`);
  logToFile(`[INFO] ${message}`);
}


function quote(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`;
}

function normalizeOptionalString(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}


function tryRun(command, options = {}) {
  log(`Running (optional): ${command}`);
  try {
    const commandToRun = options.lowerPriority === false ? command : lowerPriorityCommand(command);
    const result = execSync(commandToRun, {
      stdio: options.stdio || 'pipe',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: deployCommandEnv(options.env || process.env),
      maxBuffer: 50 * 1024 * 1024,
      timeout: options.timeoutMs || 0,
    });
    if (result) {
      if (!options.silent) {
        process.stdout.write(result);
      }
      logRawToFile(result);
    }
    return true;
  } catch (err) {
    if (err.stdout) {
      if (!options.silent) {
        process.stdout.write(err.stdout);
      }
      logRawToFile(err.stdout);
    }
    if (err.stderr) {
      if (!options.silent) {
        process.stderr.write(err.stderr);
      }
      logRawToFile(err.stderr);
    }
    log(`⚠️ Optional command failed: ${command}`);
    return false;
  }
}

function parseEnvFile(filePath) {
  const vars = {};
  if (fs.existsSync(filePath)) {
    const content = fs.readFileSync(filePath, 'utf8');
    content.split('\n').forEach(line => {
      const match = line.match(/^([^=:#]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        let value = match[2].trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        vars[key] = value;
      }
    });
  }
  return vars;
}

// Load environment variables from .env.shared, .env.development or .env.production
function loadEnvFile() {
  // Frozen source archives contain code, not operator credentials. The outer
  // launcher passes its configuration directory through to the child instead
  // of duplicating secret files into each retained source/cache generation.
  const argv = process.argv.slice(2);
  const configIndexes = argv.flatMap((arg, index) => arg === '--deploy-config-root' ? [index] : []);
  const configuredRoot = configIndexes.length ? argv[configIndexes[0] + 1] : null;
  if (configIndexes.length > 1 || (configIndexes.length && (!configuredRoot || configuredRoot.startsWith('--')))) {
    throw new Error('--deploy-config-root requires one existing absolute directory');
  }
  const configRoot = configuredRoot || process.env.AGLIT_DEPLOY_CONFIG_ROOT || REPO_ROOT;
  if (!path.isAbsolute(configRoot) || !fs.statSync(configRoot).isDirectory()) {
    throw new Error('AGLIT_DEPLOY_CONFIG_ROOT must name an existing absolute directory');
  }
  const envPreset =
    (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
    (argv.includes('--prod') || argv.includes('--production') ? 'production' : '') ||
    (argv.includes('--dev') || argv.includes('--development') ? 'development' : '') ||
    // Deploys should default to production credentials to avoid accidentally using dev creds.
    (process.env.NODE_ENV === 'development' ? 'development' : 'production');

  const envVars = {};
  const loadedFiles = [];

  // 1. Load .env.shared first (contains APPLE_TEAM_ID, CSC_NAME, etc.)
  const sharedPath = path.join(configRoot, '.env.shared');
  if (fs.existsSync(sharedPath)) {
    Object.assign(envVars, parseEnvFile(sharedPath));
    loadedFiles.push('.env.shared');
  }

  // 2. Load root env file (contains APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD).
  // For production deploys, do NOT fall back to dev env files (that can silently ship wrong creds).
  const rootEnvName = envPreset === 'development' ? '.env.development' : '.env.production';
  const rootEnvPath = path.join(configRoot, rootEnvName);
  if (fs.existsSync(rootEnvPath)) {
    Object.assign(envVars, parseEnvFile(rootEnvPath));
    loadedFiles.push(`root ${rootEnvName}`);
  } else if (envPreset === 'production') {
    const rootDotEnvPath = path.join(configRoot, '.env');
    if (fs.existsSync(rootDotEnvPath)) {
      Object.assign(envVars, parseEnvFile(rootDotEnvPath));
      loadedFiles.push('root .env (fallback)');
      log(
        `⚠️  Missing ${rootEnvName} at repo root (${rootEnvPath}); falling back to root .env for deploy credentials.`
      );
    } else {
      error(
        `Missing required ${rootEnvName} at repo root (${rootEnvPath}) and no root .env fallback found.`
      );
      process.exit(1);
    }
  }

  // 3. Load root-local overrides. Managed desktop rollout needs operator-local
  // transport credentials, and process.env may already have been normalized by
  // the production deploy env above.
  const rootLocalEnvPath = path.join(configRoot, '.env.local');
  if (fs.existsSync(rootLocalEnvPath)) {
    Object.assign(envVars, parseEnvFile(rootLocalEnvPath));
    loadedFiles.push('root .env.local');
  }

  // 4. Load package-local .env.* (overrides)
  const localEnvName = envPreset === 'development' ? '.env.development' : '.env.production';
  const localEnvPath = path.join(__dirname, '..', localEnvName);
  if (fs.existsSync(localEnvPath)) {
    Object.assign(envVars, parseEnvFile(localEnvPath));
    loadedFiles.push(`local ${localEnvName}`);
  }

  if (envPreset === 'production') {
    const requiredAppleVars = ['APPLE_NOTARY_PROFILE'];
    const missingAppleVars = requiredAppleVars.filter(key => !envVars[key]);
    if (missingAppleVars.length > 0 || !envVars.CSC_NAME) {
      const devEnvPath = path.join(configRoot, '.env.development');
      if (fs.existsSync(devEnvPath)) {
        const devEnvVars = parseEnvFile(devEnvPath);
        const fallbackKeys = [
          'APPLE_NOTARY_PROFILE',
          'APPLE_TEAM_ID',
          'CSC_NAME',
        ];
        let usedFallback = false;
        for (const key of fallbackKeys) {
          if (!envVars[key] && devEnvVars[key]) {
            envVars[key] = devEnvVars[key];
            usedFallback = true;
          }
        }
        if (usedFallback) {
          loadedFiles.push('fallback root .env.development (Apple signing vars only)');
        }
      }
    }
  }

  if (loadedFiles.length > 0) {
    log(`Loaded environment from: ${loadedFiles.join(', ')}`);

    if (envVars.CSC_NAME && envVars.CSC_NAME.startsWith('Developer ID Application:')) {
      log('Using Developer ID Application identity from CSC_NAME');
      envVars.CSC_NAME = envVars.CSC_NAME.replace(/^Developer ID Application:\s*/i, '').trim();
      log('Stripped "Developer ID Application:" prefix for CSC_NAME');
    }

    // Apply all loaded variables to process.env
    for (const [key, value] of Object.entries(envVars)) {
      process.env[key] = value;
    }

    // Verify notarization credentials
    const signingVars = ['APPLE_NOTARY_PROFILE', 'CSC_NAME'];
    const setVars = signingVars.filter(v => envVars[v]);
    const missingVars = signingVars.filter(v => !envVars[v]);

    if (setVars.length > 0) {
      log(`Code signing variables set: ${setVars.join(', ')}`);
    }

    if (getMissingMacNotarizationEnvVars().length === 0) {
      log('✅ Notarization Keychain profile configured');
    } else {
      log(`⚠️  Missing notarization credentials: ${missingVars.join(', ')}`);
      logToFile(`[WARN] Notarization may be skipped due to missing credentials`);
    }
  } else {
    log('No .env files found - code signing may be disabled');
  }
  // Keep operator configuration outside frozen source archives, including existing identities.
  process.env.AGLIT_DEPLOY_CONFIG_ROOT = configRoot;
  if (!normalizeOptionalString(process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT)) {
    process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT = path.join(configRoot, 'packages', 'managed-devices', 'secrets');
  }
}

function error(message) {
  logLine(`❌ [Deploy] ${message}`);
  logToFile(`[ERROR] ${message}`);
}

function success(message) {
  logLine(`✅ [Deploy] ${message}`);
  logToFile(`[SUCCESS] ${message}`);
}

function warn(message) {
  logLine(`⚠️ [Deploy] ${message}`);
  logToFile(`[WARN] ${message}`);
}

function run(command, options = {}) {
  log(`Running: ${command}`);
  try {
    waitForSafeHostPressure(options.label || command);
    const result = execSync(lowerPriorityCommand(command), {
      stdio: options.stdio || 'pipe',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: deployCommandEnv(options.env || process.env),
      maxBuffer: 50 * 1024 * 1024,
      timeout: options.timeoutMs || 0,
    });
    if (result) {
      if (!options.silent) {
        process.stdout.write(result);
      }
      logRawToFile(result);
    }
    return result;
  } catch (err) {
    if (err.stdout) {
      if (!options.silent) {
        process.stdout.write(err.stdout);
      }
      logRawToFile(err.stdout);
    }
    if (err.stderr) {
      if (!options.silent) {
        process.stderr.write(err.stderr);
      }
      logRawToFile(err.stderr);
    }
    error(`Command failed: ${command}`);
    error(err.message);
    process.exit(1);
  }
}


function removeReleaseDir(releaseDir) {
  if (!fs.existsSync(releaseDir)) {
    return;
  }

  const maxAttempts = process.platform === 'win32' ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.rmSync(releaseDir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        throw err;
      }
      const delayMs = 500 * attempt;
      const start = Date.now();
      while (Date.now() - start < delayMs) {
        // Busy wait for a short retry delay (no async in deploy script).
      }
    }
  }
  const isWindows = process.platform === 'win32';
  if (!isWindows) {
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fallbackDir = `${releaseDir}-stale-${timestamp}`;
  fs.renameSync(releaseDir, fallbackDir);
}

function getWindowsReleaseProcessRoots(releaseDir) {
  if (process.platform !== 'win32') {
    return [];
  }

  const roots = new Set();
  const addRoot = candidate => {
    if (!candidate) {
      return;
    }
    const normalized = path.resolve(candidate).toLowerCase().replace(/\//g, '\\');
    if (normalized) {
      roots.add(normalized);
    }
  };

  addRoot(releaseDir);
  addRoot(path.join(REPO_ROOT, 'release'));

  try {
    const repoEntries = fs.readdirSync(REPO_ROOT, { withFileTypes: true });
    for (const entry of repoEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (!entry.name.startsWith('release-staging-')) {
        continue;
      }
      addRoot(path.join(REPO_ROOT, entry.name));
    }
  } catch {}

  return Array.from(roots);
}

function stopWindowsReleaseAglitProcesses(releaseDir) {
  if (process.platform !== 'win32') {
    return;
  }

  const releaseRoots = getWindowsReleaseProcessRoots(releaseDir);
  if (releaseRoots.length === 0) {
    return;
  }

  const releaseRootList = releaseRoots.map(root => `'${root.replace(/'/g, "''")}'`).join(', ');

  try {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        [
          `$releaseRoots = @(${releaseRootList})`,
          '$killed = @()',
          '$targets = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {',
          "  $name = if ($_.Name) { $_.Name } else { '' }",
          "  if ($name -notlike 'Aglit AI*.exe' -and $name -notlike 'Aglit.AI-*.exe') { return $false }",
          "  $exePath = if ($_.ExecutablePath) { $_.ExecutablePath.ToLowerInvariant().Replace('/', '\\') } else { '' }",
          "  $cmdLine = if ($_.CommandLine) { $_.CommandLine.ToLowerInvariant().Replace('/', '\\') } else { '' }",
          '  $matches = $false',
          '  foreach ($root in $releaseRoots) {',
          '    if (-not $root) { continue }',
          '    if (($exePath -and $exePath.Contains($root)) -or ($cmdLine -and $cmdLine.Contains($root))) {',
          '      $matches = $true',
          '      break',
          '    }',
          '  }',
          '  $matches',
          '}',
          'foreach ($target in $targets) {',
          '  try {',
          '    Stop-Process -Id $target.ProcessId -Force -ErrorAction Stop',
          "    $killed += ($target.Name + ':' + $target.ProcessId)",
          '  } catch {}',
          '}',
          '$killed -join ","',
        ].join('; '),
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
      }
    );

    const killed = String(result.stdout || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    if (killed.length > 0) {
      log(`Stopped release-scoped app processes for Windows deploy cleanup: ${killed.join(', ')}`);
    }
  } catch (error) {
    log(`⚠️ Failed to stop release-scoped app processes: ${error?.message || String(error)}`);
  }
}

function runGit(command, { silent = true } = {}) {
  try {
    return execSync(command, {
      stdio: silent ? 'pipe' : 'inherit',
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: process.env,
    }).trim();
  } catch (err) {
    if (!silent) {
      error(`Git command failed: ${command}`);
    }
    throw err;
  }
}

function getCurrentBranch() {
  const sourceBranch = normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_BRANCH);
  if (sourceBranch) {
    return sourceBranch;
  }
  try {
    return runGit('git symbolic-ref --short HEAD');
  } catch {
    return 'master';
  }
}

function getCurrentCommitSha() {
  const sourceCommit = normalizeOptionalString(process.env.AGLIT_DEPLOY_SOURCE_COMMIT);
  if (sourceCommit) {
    return sourceCommit;
  }
  return runGit('git rev-parse HEAD');
}


function getTrackedWorkingTreeChanges({ repoRoot = REPO_ROOT } = {}) {
  try {
    const trackedChanges = execSync('git diff --name-only --diff-filter=ACDMRTUXB HEAD', {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    const untrackedChanges = execSync('git ls-files --others --exclude-standard', {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    return [...new Set(`${trackedChanges}\n${untrackedChanges}`.split('\n'))]
      .map(line => line.trim())
      .filter(Boolean)
      .sort();
  } catch {
    return null;
  }
}


function shouldRunManagedDesktopTarget(target, changedFiles) {
  if (!Array.isArray(changedFiles)) {
    return true;
  }
  if (changedFiles.length === 0) {
    return false;
  }

  const rawPrefixes = MANAGED_DESKTOP_TARGET_RULES[target];
  if (!Array.isArray(rawPrefixes) || rawPrefixes.length === 0) {
    return true;
  }

  const normalizedPrefixes = rawPrefixes
    .map(prefix => normalizeOptionalString(prefix))
    .filter(Boolean);

  return changedFiles.some(filePath =>
    normalizedPrefixes.some(prefix => filePath.startsWith(prefix))
  );
}


function buildNxRunCommand({ project, target }) {
  return `pnpm exec nx run ${quote(`${project}:${target}`)} --outputStyle=stream`;
}


function syncWithOrigin(branch) {
  log(`Syncing with origin/${branch}...`);
  const fetchOk = tryRun(`git fetch origin ${branch}`, { silent: true });
  if (!fetchOk) {
    log(`⚠️  Unable to fetch origin/${branch}. Continuing without sync.`);
    return;
  }

  try {
    const counts = runGit(`git rev-list --left-right --count origin/${branch}...HEAD`);
    const [behind, ahead] = counts.split(/\s+/).map(Number);
    if (Number.isFinite(behind) && behind > 0) {
      log(`Local ${branch} is behind origin/${branch} by ${behind} commit(s). Rebasing...`);
      run(`git pull --rebase origin ${branch}`);
    } else if (Number.isFinite(ahead) && ahead > 0) {
      log(`Local ${branch} is ahead of origin/${branch} by ${ahead} commit(s).`);
    } else {
      log(`Local ${branch} is up to date with origin/${branch}.`);
    }
  } catch (err) {
    log(`⚠️  Unable to compare with origin/${branch}. Continuing without sync.`);
  }
}


let cachedRuntimeModelsArchiveMapping = null;
let runtimeModelsArchiveCleanupRegistered = false;

function resolveRuntimeModelsArchiveName() {
  const override = normalizeOptionalString(process.env.AGLIT_RUNTIME_MODELS_ARCHIVE_NAME);
  if (override) {
    return override;
  }
  return DEFAULT_RUNTIME_MODELS_ARCHIVE_NAME;
}

function resolveRuntimeModelsSourceDir() {
  const candidates = [
    path.join(__dirname, '..', 'dist', 'models'),
    path.join(__dirname, '..', 'public', 'models'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      const entries = fs.readdirSync(candidate);
      if (entries.length > 0) {
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

function getRuntimeModelsArchiveMapping() {
  if (
    cachedRuntimeModelsArchiveMapping?.source &&
    fs.existsSync(cachedRuntimeModelsArchiveMapping.source)
  ) {
    return cachedRuntimeModelsArchiveMapping;
  }

  const sourceDir = resolveRuntimeModelsSourceDir();
  if (!sourceDir) {
    log('⚠️  dist/models not found; skipping runtime models archive staging.');
    return null;
  }

  const archiveName = resolveRuntimeModelsArchiveName();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-models-'));
  const archivePath = path.join(tempRoot, archiveName);
  const tarExecutable = resolveTarExecutable();
  const result = spawnSync(tarExecutable, ['-czf', archivePath, '-C', sourceDir, '.'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });

  if (result.status !== 0 || !fs.existsSync(archivePath)) {
    warn(
      `Failed to stage runtime dist/models archive from ${sourceDir}: ${
        (result.stderr || result.stdout || '').trim() || 'tar failed'
      }`
    );
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
    return null;
  }

  if (!runtimeModelsArchiveCleanupRegistered) {
    runtimeModelsArchiveCleanupRegistered = true;
    process.once('exit', () => {
      try {
        if (cachedRuntimeModelsArchiveMapping?.source) {
          fs.rmSync(path.dirname(cachedRuntimeModelsArchiveMapping.source), {
            recursive: true,
            force: true,
          });
        }
      } catch {}
    });
  }

  cachedRuntimeModelsArchiveMapping = {
    source: archivePath,
    name: archiveName,
  };
  return cachedRuntimeModelsArchiveMapping;
}

function collectRuntimeAssetMappings() {
  const mappings = [];
  const venvRoot = path.join(__dirname, '..', 'resources', 'python-venvs', process.platform);
  const manifestPath = path.join(venvRoot, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const bundles = Array.isArray(manifest.bundles) ? manifest.bundles : [];
      const missingArchives = bundles.filter(bundle => {
        const archiveName = typeof bundle?.archive === 'string' ? bundle.archive : '';
        return archiveName && !fs.existsSync(path.join(venvRoot, archiveName));
      });
      if (missingArchives.length > 0) {
        log(
          `Runtime venv archives missing from ${venvRoot}; regenerating ${missingArchives
            .map(bundle => bundle.archive)
            .join(', ')}`
        );
        run(`node scripts/bundle-python-venvs.js --platform ${quote(process.platform)}`, {
          cwd: DESKTOP_APP_DIR,
          stdio: 'inherit',
        });
      }
      for (const bundle of bundles) {
        const archiveName = typeof bundle?.archive === 'string' ? bundle.archive : '';
        const assetName = typeof bundle?.asset === 'string' ? bundle.asset : archiveName;
        if (
          ['stt.tar.gz', 'tts.tar.gz', 'home-assistant.tar.gz', 'vision.tar.gz'].includes(
            assetName
          ) ||
          ['home-assistant.tar.gz', 'vision.tar.gz'].includes(archiveName)
        ) {
          continue;
        }
        const sourcePath = path.join(venvRoot, bundle.archive);
        if (!fs.existsSync(sourcePath)) {
          continue;
        }
        mappings.push({
          source: sourcePath,
          name: assetName,
        });
      }
    } catch (error) {
      log(`⚠️  Failed to read venv manifest for runtime assets: ${error.message}`);
    }
  }

  const optionalRuntimeFiles = [];

  const mappedNames = new Set(mappings.map(item => item.name));
  for (const entry of optionalRuntimeFiles) {
    if (mappedNames.has(entry.name)) {
      continue;
    }
    const source = entry.candidates.find(candidate => {
      try {
        return fs.existsSync(candidate) && fs.statSync(candidate).size >= entry.minBytes;
      } catch {
        return false;
      }
    });
    if (!source) {
      continue;
    }
    mappings.push({ source, name: entry.name });
    mappedNames.add(entry.name);
  }

  const runtimeModelsArchive = getRuntimeModelsArchiveMapping();
  if (runtimeModelsArchive && !mappedNames.has(runtimeModelsArchive.name)) {
    mappings.push(runtimeModelsArchive);
    mappedNames.add(runtimeModelsArchive.name);
  }

  return mappings;
}

function stageRuntimeAssets(releaseDir, mappings) {
  if (mappings.length === 0) {
    return [];
  }
  const runtimeDir = path.join(releaseDir, 'runtime-assets');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const staged = [];
  for (const mapping of mappings) {
    const targetPath = path.join(runtimeDir, mapping.name);
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      fs.linkSync(mapping.source, targetPath);
    } catch (error) {
      fs.copyFileSync(mapping.source, targetPath);
    }
    staged.push(targetPath);
  }
  return staged;
}


function resolveTarExecutable() {
  if (process.platform !== 'win32') {
    return 'tar';
  }
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    process.env.AGLIT_TAR_PATH,
    path.join(systemRoot, 'System32', 'tar.exe'),
    path.join(systemRoot, 'System32', 'bsdtar.exe'),
    'tar.exe',
    'tar',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!candidate.includes('\\') && !candidate.includes('/')) {
      return candidate;
    }
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Continue to next candidate.
    }
  }
  return 'tar';
}


function getCurrentVersion() {
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const version = process.env.AGLIT_PACKAGE_RELEASE_VERSION;
  if (!version) return packageJson.version;
  const source = getCurrentCommitSha();
  if (process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app' ||
      version !== require('../../../scripts/deploy/package-release-version.cjs').packageVersion(REPO_ROOT, 'desktop-app', source, require('../../../scripts/deploy/package-release-version.cjs').continuousSource(source))) throw new Error('Invalid helper-resolved desktop release version');
  return version;
}

function bumpVersion(type = 'patch') {
  log(`Bumping ${type} version...`);

  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const currentVersion = packageJson.version;

  // Parse current version
  const [major, minor, patch] = currentVersion.split('.').map(Number);

  let newVersion;
  switch (type) {
    case 'major':
      newVersion = `${major + 1}.0.0`;
      break;
    case 'minor':
      newVersion = `${major}.${minor + 1}.0`;
      break;
    case 'patch':
    default:
      newVersion = `${major}.${minor}.${patch + 1}`;
      break;
  }

  // Update package.json
  packageJson.version = newVersion;
  fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');

  log(`Version bumped: ${currentVersion} → ${newVersion}`);
  return newVersion;
}

async function runCheckAsync(name, command, options = {}) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const isWindows = process.platform === 'win32';
    const child = require('child_process').spawn(
      isWindows ? 'cmd.exe' : 'sh',
      isWindows ? ['/d', '/s', '/c', command] : ['-c', lowerPriorityCommand(command)],
      {
        cwd: options.cwd || process.cwd(),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => {
      stdout = (stdout + data.toString()).slice(-32_000);
    });
    child.stderr.on('data', data => {
      stderr += data.toString();
    });

    child.on('close', code => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      if (code === 0) {
        resolve({ name, elapsed });
      } else {
        reject(new Error(`${name} failed (${elapsed}s):\n${stdout}\n${stderr}`));
      }
    });
  });
}

async function runChecks({ managedRollout = false, changedFiles = null } = {}) {
  log(`Running pre-build checks${managedRollout ? ' (managed rollout mode)' : ''}...`);

  // 0. Check for uncommitted changes that could cause staged/working mismatch
  log('Checking for clean working directory...');
  try {
    const status = runGit('git status --porcelain');
    if (status.trim().length > 0) {
      const lines = status.trim().split('\n');
      const modifiedFiles = lines.filter(l => !l.startsWith('??')); // Ignore untracked
      if (modifiedFiles.length > 0) {
        log('⚠️  Warning: You have uncommitted changes:');
        modifiedFiles.slice(0, 5).forEach(l => logLine(`    ${l}`));
        if (modifiedFiles.length > 5) {
          logLine(`    ... and ${modifiedFiles.length - 5} more`);
        }
        log('Commit only the files you own. Do not stash concurrent working-tree work.');
      }
    }
  } catch {
    // Ignore git errors - non-fatal check
  }

  // 0b. Ensure workspace packages that expose generated/dist types are built before running tsc.
  // A clean clone can otherwise fail TypeScript checks (missing dist/ and generated/ files).
  try {
    log('Building workspace dependencies required for type checks...');
    // Avoid running @aglit-ai/types prebuild branding generation during deploy checks (it can
    // rewrite tracked icon assets). We only need the generated TypeScript interfaces.
    run('pnpm --filter @aglit-ai/types run generate:interfaces', { cwd: REPO_ROOT });
    // Build dist/ outputs for packages that publish type entrypoints from dist. A committed-source
    // managed rollout starts without generated or ignored build artifacts, so its full-bundle
    // prechecks need the same prerequisites as a normal deploy. Runtime-only managed fast paths
    // skip runChecks entirely and remain lean.
    // Use `pnpm exec` to avoid triggering the types prebuild hook (branding assets).
    run('pnpm --filter @aglit-ai/types exec tsc', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/sdk run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/crypto run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/public-api-client run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/desktop-app run sync:interfaces', { cwd: REPO_ROOT });
    success('Workspace dependency builds completed');
  } catch (err) {
    error(`Workspace dependency build failed: ${err.message}`);
    process.exit(1);
  }

  // Fail fast on the first lint/type error to avoid wasting deploy time.
  log('Running lint and type checks (fail-fast)...');
  const desktopAppDir = path.join(__dirname, '..');
  const checks = managedRollout
    ? [
        {
          name: 'TypeScript (frontend)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-ui',
          }),
        },
        {
          name: 'TypeScript (electron/API)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-electron',
          }),
        },
      ]
    : [
        {
          name: 'TypeScript (frontend)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-ui',
          }),
        },
        {
          name: 'TypeScript (electron/API)',
          command: buildNxRunCommand({
            project: NX_DESKTOP_PROJECT,
            target: 'typecheck-electron',
          }),
        },
        {
          name: 'ESLint (frontend)',
          command: 'pnpm exec eslint src --ext .ts,.tsx,.js,.jsx --quiet',
        },
        {
          name: 'ESLint (API)',
          command:
            'pnpm exec eslint api/src --ext .ts --quiet --no-config-lookup --config api/eslint.config.mjs',
        },
      ];

  for (const check of checks) {
    if (
      managedRollout &&
      !shouldRunManagedDesktopTarget(
        check.name === 'TypeScript (frontend)' ? 'typecheck-ui' : 'typecheck-electron',
        changedFiles
      )
    ) {
      log(`Skipping ${check.name}; no relevant tracked changes for managed rollout.`);
      continue;
    }
    try {
      const { name, elapsed } = await runCheckAsync(check.name, check.command, {
        cwd: desktopAppDir,
      });
      success(`${name} passed (${elapsed}s)`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      error(
        `Fail-fast precheck stop: ${check.name} failed; skipping remaining checks and packaging.`
      );
      error(message);
      process.exit(1);
    }
  }

  success('All pre-build checks passed');
}

function buildApp() {
  log('Building application...');

  // Clean dist folder first to prevent stale asset issues
  log('Cleaning dist folder...');
  run('pnpm run clean:dist');

  // Build desktop app
  run('pnpm run build:app');

  // Validate DI container to catch circular dependency issues
  log('Validating DI container...');
  run('pnpm run validate:di');

  // Validate dist assets match index.html references
  log('Validating dist assets...');
  run('pnpm run validate:dist');

  success('Application built and validated successfully');
}


const FORBIDDEN_BUNDLED_CREDENTIAL_EXTENSIONS = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.mobileprovision',
  '.cer',
  '.crt',
  '.csr',
];

// Specific credential file names we never want shipped inside app bundles or release zips.
// (Extensions alone don't catch JSON credentials like Google service account keys.)
const FORBIDDEN_BUNDLED_CREDENTIAL_FILENAMES = [
  'google-play-key.json',
  'credentials.json',
  'oauth-tokens.json',
  'auth.json',
  'sdk-ipc.json',
  'app-rsa-key.pem',
];

function listZipEntries(zipPath) {
  if (!fs.existsSync(zipPath)) {
    throw new Error('Release ZIP is missing');
  }

  try {
    // unzip -Z1 prints one entry per line and avoids fragile column parsing.
    const listing = execSync(`unzip -Z1 ${quote(zipPath)}`, {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return listing
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  } catch (err) {
    throw new Error(`Unable to inspect release ZIP: ${err.message}`);
  }
}

function looksLikeEnvFileName(fileName) {
  if (!fileName) {
    return false;
  }

  const base = (fileName.split('/').pop() || fileName).toLowerCase();
  return base === '.env' || base.startsWith('.env.');
}

function looksLikeForbiddenCredentialFileName(fileName) {
  if (!fileName) {
    return false;
  }
  const base = (fileName.split('/').pop() || fileName).toLowerCase();
  return FORBIDDEN_BUNDLED_CREDENTIAL_FILENAMES.includes(base);
}

function scanZipForLeakedEnvCredentials(zipPath) {
  const entries = listZipEntries(zipPath);
  if (entries.length === 0) {
    throw new Error('Release ZIP has no entries');
  }

  const findings = [];
  for (const entry of entries) {
    if (entry.endsWith('/')) {
      continue;
    }
    // Flag forbidden credential filenames (even if they're not .env*)
    if (looksLikeForbiddenCredentialFileName(entry)) {
      findings.push({ entry, forbiddenFileName: entry.split('/').pop() || entry });
      continue;
    }
    if (looksLikeEnvFileName(entry)) findings.push({ entry, forbiddenFileName: '.env' });
  }

  return { leaked: findings.length > 0, findings };
}

function assertNoBundledEnvFiles({ releaseDir, version }) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const appResourcesDir = path.join(
    releaseDir,
    `mac-${arch}`,
    `${macProductName}.app`,
    'Contents',
    'Resources'
  );
  // If resources cannot be inspected, packaging must not be reported as safe.
  const resourceEntries = fs.readdirSync(appResourcesDir, { withFileTypes: true });
  const diskEnvFiles = resourceEntries
    .filter(entry => entry.isFile() && looksLikeEnvFileName(entry.name))
    .map(entry => entry.name);
  if (diskEnvFiles.length > 0) {
    error(`Security check failed: bundled app contains forbidden env files: ${diskEnvFiles.join(', ')}`);
    error(`Bundle path: ${appResourcesDir}`);
    process.exit(1);
  }

  // Block obviously credential-like files from being shipped in app resources.
  {
    const forbiddenExtHits = resourceEntries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => FORBIDDEN_BUNDLED_CREDENTIAL_EXTENSIONS.includes(path.extname(name).toLowerCase()));

    const forbiddenNameHits = resourceEntries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => looksLikeForbiddenCredentialFileName(name));

    if (forbiddenExtHits.length > 0) {
      error(
        `Security check failed: bundled app contains forbidden credential files: ${forbiddenExtHits.join(
          ', '
        )}`
      );
      error(`Bundle path: ${appResourcesDir}`);
      process.exit(1);
    }

    if (forbiddenNameHits.length > 0) {
      error(
        `Security check failed: bundled app contains forbidden credential filenames: ${forbiddenNameHits.join(
          ', '
        )}`
      );
      error(`Bundle path: ${appResourcesDir}`);
      process.exit(1);
    }
  }

  if (!version || !fs.existsSync(releaseDir)) {
    return;
  }

  const zipArtifacts = fs
    .readdirSync(releaseDir)
    .filter(
      file =>
        file.includes(`-${version}-`) &&
        file.includes(`mac-${arch}`) &&
        file.toLowerCase().endsWith('.zip')
    );

  const zipLeaks = [];
  for (const file of zipArtifacts) {
    const artifactPath = path.join(releaseDir, file);
    const scan = scanZipForLeakedEnvCredentials(artifactPath);
    if (scan.leaked) {
      zipLeaks.push({ file, findings: scan.findings });
    }
  }

  if (zipLeaks.length > 0) {
    error(
      'Security check failed: one or more mac zip artifacts contain forbidden env/credential files.'
    );
    for (const leak of zipLeaks) {
      error(`  ${leak.file}`);
      for (const finding of leak.findings) {
        if (finding.forbiddenFileName) {
          error(
            `    - ${finding.entry}: forbidden credential filename (${finding.forbiddenFileName})`
          );
        } else {
          error(`    - ${finding.entry}: forbidden`);
        }
      }
    }
    process.exit(1);
  }

  success('Verified mac artifacts do not contain bundled env credentials');
}

async function streamFileIncludes(filePath, needle) {
  return new Promise(resolve => {
    if (!filePath || !needle) {
      resolve(false);
      return;
    }

    const needleBuf = Buffer.from(String(needle));
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    let carry = Buffer.alloc(0);

    const done = found => {
      try {
        stream.destroy();
      } catch {}
      resolve(found);
    };

    stream.on('data', chunk => {
      const buf = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
      if (buf.includes(needleBuf)) {
        done(true);
        return;
      }

      // Keep only a small tail to cover boundary matches.
      const keep = Math.max(needleBuf.length - 1, 0);
      carry = keep > 0 ? buf.subarray(buf.length - Math.min(keep, buf.length)) : Buffer.alloc(0);
    });

    stream.on('error', () => done(false));
    stream.on('end', () => done(false));
  });
}

async function assertNoPersonalIdentifiers({ releaseDir }) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const resourcesDir = path.join(
    releaseDir,
    `mac-${arch}`,
    `${macProductName}.app`,
    'Contents',
    'Resources'
  );
  const appAsarPath = path.join(resourcesDir, 'app.asar');

  // These should never appear in production artifacts.
  const needles = [
    '/Users/allen/',
    'Library/Application Support/Aglit AI (Dev)/agents/',
    'Library/Application Support/Aglit AI/agents/',
  ];

  if (!fs.existsSync(appAsarPath)) {
    throw new Error(`Personal identifier scan requires packaged archive: ${appAsarPath}`);
  }

  for (const needle of needles) {
    // Streaming scan avoids holding ~800MB in memory.
    // Note: this is a blunt safety net; it only checks app.asar, not unpacked resources.
    // (We already block bundled .env secrets separately.)
    // eslint-disable-next-line no-await-in-loop
    const found = await streamFileIncludes(appAsarPath, needle);
    if (found) {
      error(`Security check failed: packaged app.asar contains forbidden identifier: ${needle}`);
      process.exit(1);
    }
  }

  success('Verified app.asar does not contain forbidden personal identifiers');
}


// Bind cache/provenance records to both executable MCP files, not directory mtimes.


// CLI upgrades are independent of Electron/native addon repair and must reach
// every target, including guests that missed an earlier dependency rollout.


async function packageInstallers({ noSign = false, version = '', standardArchiveOnly = false, managedVmShell = false, runSmokeTests = true } = {}) {
  const githubRelease = process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app';
  // Determine target based on platform
  const platform = process.platform;
  if (platform === 'win32' && process.arch === 'x64') {
    await require('./utils/windows-cloudflared-package.cjs').prepareWindowsCloudflared({ projectRoot: REPO_ROOT, packageNodeModules: path.join(DESKTOP_APP_DIR, 'node_modules') });
  }
  const targets =
    platform === 'darwin' ? ['--mac'] : platform === 'win32' ? ['--win'] : ['--linux'];
  const stagingMacArchive = githubRelease && platform === 'darwin' && desktopEnvironment?.environment === 'staging';
  if (standardArchiveOnly || stagingMacArchive) {
    if (!['darwin', 'win32'].includes(platform)) {
      throw new Error('Standard archive packaging requires a native Mac or Windows builder');
    }
    targets.push('zip');
  }
  // Public assets are uploaded only by the admitted publisher after inspection.
  if (githubRelease) targets.push('--publish', 'never');
  const platformName = platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows' : 'Linux';

  log(
    `Packaging installers for ${platformName}${noSign ? ' (signing/notarization skipped)' : ''}...`
  );
  const packageStartMs = Date.now();
  log(`⏱️ Packaging start: ${new Date(packageStartMs).toISOString()}`);

  // Clean release directory
  let releaseDir = getReleaseDir();
  if (process.platform === 'win32') {
    // Best-effort: stop stale unpacked/release-staging app instances that can lock artifacts
    // and later block in-app updater handoff.
    stopWindowsReleaseAglitProcesses(releaseDir);
  }
  try {
    removeReleaseDir(releaseDir);
  } catch (err) {
    if (process.platform !== 'win32') {
      error(`Unable to clean release directory: ${releaseDir}`);
      error('Close any process using files in the release folder and retry.');
      process.exit(1);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fallbackDir = `${releaseDir}-staging-${timestamp}`;
    log(`⚠️ Unable to clean release dir; using fallback output: ${fallbackDir}`);
    setReleaseDir(fallbackDir);
    releaseDir = fallbackDir;
    fs.mkdirSync(releaseDir, { recursive: true });
  }

  // Compiler timing records are written before electron-builder recreates output.
  fs.mkdirSync(releaseDir, { recursive: true, mode: 0o700 });

  const env = { ...process.env };
  // The pinned builder maps normal to ZIP level 7 and NSIS payload level 9.
  // Use fast lossless compression without changing either archive format.
  if (githubRelease && platform === 'win32') env.ELECTRON_BUILDER_COMPRESSION_LEVEL = '1';
  // The public Windows payload contains standalone Python, but no venv archives.
  // Keep preparing the archives when local packaged smoke tests need them.
  delete env.AGLIT_WINDOWS_PUBLIC_STANDALONE_PYTHON_ONLY;
  if (githubRelease && platform === 'win32' && !runSmokeTests) {
    env.AGLIT_WINDOWS_PUBLIC_STANDALONE_PYTHON_ONLY = '1';
  }
  if (managedVmShell) env.APPLE_SKIP_NOTARIZE = '1';
  else if (githubRelease && !noSign) delete env.APPLE_SKIP_NOTARIZE;
  if (noSign) {
    env.APPLE_SKIP_NOTARIZE = '1';
    env.SKIP_CODE_SIGNING = '1';
    env.CSC_FOR_PULL_REQUEST = 'true';
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  }

  if (platform === 'darwin' && !noSign) {
    // Local inference provisions its private Python environment from pinned public packages.
    env.AGLIT_BUNDLE_RUNTIME_PYTHON = '0';
    if (githubRelease) {
      // Public prebuild signs native helpers before electron-builder runs. Give
      // those children the same existing keychain as the final bundle signer.
      const keychainPath = prepareManagedMacSigningKeychain({ log, warn });
      if (keychainPath) Object.assign(env, require('./utils/managed-macos-signing-keychain').signingEnvironment());
    }
  }

  if (platform === 'darwin' && !noSign && !managedVmShell && !githubRelease) {
    assertMacNotarizationCredentials();
  }

  const packageScript = standardArchiveOnly && process.env.AGLIT_PIPELINE_BUILD_LANE ? 'package:pipeline' : 'package';
  run(`pnpm run ${packageScript} ${targets.join(' ')}`, { env, cwd: DESKTOP_APP_DIR, stdio: 'inherit' });

  if (platform === 'darwin' && version) {
    assertNoBundledEnvFiles({ releaseDir, version });
    await assertNoPersonalIdentifiers({ releaseDir });
  }

  // Ensure Windows differential update artifacts exist (blockmaps).
  if (platform === 'win32' && !standardArchiveOnly) {
    // Public releases select only their closed installer asset, never builder scratch executables.
    const installerNames = githubRelease
      ? require('../../../scripts/deploy/github-package-contract.cjs')
        .assetNames(version, 'win', 'desktop-app', desktopEnvironment).filter(name => name.endsWith('.exe'))
      : undefined;
    ensureWindowsBlockmaps(releaseDir, { installerNames });
    validateWindowsReleaseArtifacts(releaseDir, {
      requireUpdaterManifest: !githubRelease,
      installerNames,
    });
  }
  if (platform === 'darwin') {
    if (!standardArchiveOnly) validateMacReleaseArtifacts(releaseDir, version, { requireUpdaterManifest: !githubRelease });
    if (!noSign) {
      verifyMacCodeSigning(releaseDir);
      if (!managedVmShell && !githubRelease) verifyMacNotarization(releaseDir);
    }
  }

  success('Installers packaged successfully');
  const packageEndMs = Date.now();
  log(
    `⏱️ Packaging end: ${new Date(packageEndMs).toISOString()} (${(
      (packageEndMs - packageStartMs) /
      1000
    ).toFixed(1)}s)`
  );

  // Timing breakdown (macOS only) using artifact mtimes
  if (platform === 'darwin') {
    try {
      const version = getCurrentVersion();
      const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
      const appBundlePath = path.join(releaseDir, `mac-${arch}`, `${macProductName}.app`);
      const dmgPath = path.join(releaseDir, `${macArtifactStem}-${version}-mac-${arch}.dmg`);
      const dmgBlockmapPath = path.join(releaseDir, `${macArtifactStem}-${version}-mac-${arch}.dmg.blockmap`);
      const zipPath = path.join(releaseDir, `${macArtifactStem}-${version}-mac-${arch}.zip`);
      const zipBlockmapPath = path.join(releaseDir, `${macArtifactStem}-${version}-mac-${arch}.zip.blockmap`);

      const toIso = ms => new Date(ms).toISOString();
      const formatDur = ms => `${(ms / 1000).toFixed(1)}s`;
      const statMtime = filePath =>
        fs.existsSync(filePath) ? fs.statSync(filePath).mtimeMs : null;

      const appMtime = statMtime(appBundlePath);
      const dmgMtime = statMtime(dmgPath);
      const dmgBlockMtime = statMtime(dmgBlockmapPath);
      const zipMtime = statMtime(zipPath);
      const zipBlockMtime = statMtime(zipBlockmapPath);

      log('📊 Packaging timing breakdown (from file mtimes):');
      if (appMtime) {
        logLine(
          `  🧱 App bundle ready: ${toIso(appMtime)} (+${formatDur(appMtime - packageStartMs)})`
        );
      } else {
        logLine(`  🧱 App bundle ready: not found at ${appBundlePath}`);
      }

      if (appMtime && dmgMtime) {
        logLine(`  🔏 Signing + notarization window: ${formatDur(dmgMtime - appMtime)}`);
      }

      if (dmgMtime) {
        logLine(`  💿 DMG created: ${toIso(dmgMtime)}`);
      }
      if (dmgMtime && dmgBlockMtime) {
        logLine(`  🧱 DMG blockmap: ${formatDur(dmgBlockMtime - dmgMtime)}`);
      }

      if (zipMtime) {
        logLine(`  📦 ZIP created: ${toIso(zipMtime)}`);
      }
      if (dmgBlockMtime && zipMtime) {
        logLine(`  📦 ZIP build duration: ${formatDur(zipMtime - dmgBlockMtime)}`);
      }
      if (zipMtime && zipBlockMtime) {
        logLine(`  🧱 ZIP blockmap: ${formatDur(zipBlockMtime - zipMtime)}`);
      }
    } catch (err) {
      log(`⚠️  Unable to compute packaging timing breakdown: ${err.message}`);
    }
  }

  // List created files
  if (fs.existsSync(releaseDir)) {
    const files = fs.readdirSync(releaseDir);
    log('Created installer files:');
    files.forEach(file => {
      logLine(`  📦 ${file}`);
    });
  }
}


function toFileUrlPath(targetPath) {
  const { pathToFileURL } = require('url');
  return pathToFileURL(path.resolve(targetPath)).toString();
}

async function runPackagedSmokeTests({ version }) {
  const releaseDir = getReleaseDir();
  const runtimeAssetsDir = path.join(releaseDir, 'runtime-assets');
  // Smoke tests run before GitHub release upload. Stage runtime assets locally first
  // so prod-deps can extract bundled venv archives from file:// paths instead of
  // probing unpublished release URLs.
  if (fs.existsSync(runtimeAssetsDir)) {
    fs.rmSync(runtimeAssetsDir, { recursive: true, force: true });
  }
  const runtimeMappings = collectRuntimeAssetMappings();
  const stagedRuntimeAssets = stageRuntimeAssets(releaseDir, runtimeMappings);
  if (stagedRuntimeAssets.length > 0) {
    log(`Staged ${stagedRuntimeAssets.length} runtime assets for smoke tests: ${runtimeAssetsDir}`);
  }
  const runtimeAssetBaseUrl = fs.existsSync(runtimeAssetsDir)
    ? toFileUrlPath(runtimeAssetsDir)
    : '';

  const env = { ...process.env };
  // Allow smoke canary app launches to run alongside an already-open prod app.
  env.AGLIT_ALLOW_MULTIPLE_INSTANCES = (process.env.AGLIT_ALLOW_MULTIPLE_INSTANCES || '1').trim();
  if (runtimeAssetBaseUrl) {
    env.AGLIT_RUNTIME_ASSET_BASE_URL = runtimeAssetBaseUrl;
  }

  if (process.platform === 'darwin') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const appPath = path.join(releaseDir, `mac-${arch}`, `${macProductName}.app`);
    const resourcesRoot = path.join(appPath, 'Contents', 'Resources');
    const execPath = path.join(appPath, 'Contents', 'MacOS', macProductName);

    if (!fs.existsSync(resourcesRoot)) {
      error(`Smoke tests: packaged resources missing at ${resourcesRoot}`);
      process.exit(1);
    }
    if (!fs.existsSync(execPath)) {
      error(`Smoke tests: packaged app executable missing at ${execPath}`);
      process.exit(1);
    }

    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
    env.AGLIT_SMOKE_APP_EXEC_PATH = execPath;
  } else if (process.platform === 'win32') {
    // Prefer the unpacked build directory that electron-builder uses to construct installers.
    const unpackedDir = path.join(releaseDir, 'win-unpacked');
    const resourcesRoot = path.join(unpackedDir, 'resources');
    const execPath = path.join(unpackedDir, 'Aglit AI.exe');

    if (!fs.existsSync(resourcesRoot) || !fs.existsSync(execPath)) {
      error(`Smoke tests: expected win-unpacked artifacts missing at ${unpackedDir}`);
      error(
        'Ensure electron-builder produced win-unpacked; if not, build a dir target before deploy.'
      );
      process.exit(1);
    }

    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
    env.AGLIT_SMOKE_APP_EXEC_PATH = execPath;
  } else {
    // Linux support can vary by target output; best-effort using linux-unpacked if present.
    const unpackedDir = path.join(releaseDir, 'linux-unpacked');
    const resourcesRoot = path.join(unpackedDir, 'resources');
    if (!fs.existsSync(resourcesRoot)) {
      error(`Smoke tests: expected linux-unpacked resources missing at ${resourcesRoot}`);
      process.exit(1);
    }
    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
  }

  log('Running packaged production smoke tests (prod-deps + prod-canary)...');
  try {
    run('pnpm run smoke:prod-release', { env, stdio: 'inherit' });
    success('Packaged production smoke tests passed');
  } finally {
    if (process.platform === 'win32') {
      // Smoke runs launch unpacked app binaries; ensure they never linger into normal
      // installed-app update flows.
      stopWindowsReleaseAglitProcesses(releaseDir);
    }
  }
}

function resolveAppBuilderPath() {
  const appBuilderPath = path.join(
    REPO_ROOT,
    'node_modules',
    'app-builder-bin',
    'win',
    'x64',
    'app-builder.exe'
  );
  return fs.existsSync(appBuilderPath) ? appBuilderPath : null;
}

function ensureWindowsBlockmaps(releaseDir, { installerNames } = {}) {
  if (process.platform !== 'win32') {
    return;
  }

  if (!fs.existsSync(releaseDir)) {
    error(`Release directory not found: ${releaseDir}`);
    process.exit(1);
  }

  const exeFiles = installerNames ?? fs.readdirSync(releaseDir)
    .filter(file => file.toLowerCase().endsWith('.exe'));

  if (exeFiles.length === 0) {
    error(`No Windows installer .exe found in ${releaseDir}`);
    process.exit(1);
  }

  for (const exeFile of exeFiles) {
    const exePath = path.join(releaseDir, exeFile);
    const blockmapPath = `${exePath}.blockmap`;
    if (installerNames && !isRegularNonemptyReleaseFile(exePath)) {
      error(`Missing or invalid Windows installer ${exeFile}`);
      process.exit(1);
    }
    if (fs.existsSync(blockmapPath)) {
      continue;
    }
    // Current electron-builder writes its own blockmap without app-builder-bin.
    // The legacy generator is needed only when that artifact is actually absent.
    const appBuilderPath = resolveAppBuilderPath();
    if (!appBuilderPath) {
      error('Missing app-builder binary for the missing installer blockmap.');
      process.exit(1);
    }
    log(`Generating blockmap for ${exeFile}...`);
    run(`"${appBuilderPath}" blockmap --input "${exePath}" --output "${blockmapPath}"`, {
      stdio: 'inherit',
    });
  }
}

function isRegularNonemptyReleaseFile(file) {
  try {
    const info = fs.lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() && info.size > 0;
  } catch {
    return false;
  }
}

function validateWindowsReleaseArtifacts(releaseDir, { requireUpdaterManifest = true, installerNames } = {}) {
  if (process.platform !== 'win32') {
    return;
  }

  const latestPath = path.join(releaseDir, 'latest.yml');
  if (requireUpdaterManifest && !fs.existsSync(latestPath)) {
    error(`Missing latest.yml in release directory: ${releaseDir}`);
    process.exit(1);
  }

  const exeFiles = installerNames ?? fs.readdirSync(releaseDir)
    .filter(file => file.toLowerCase().endsWith('.exe'));
  for (const exeFile of exeFiles) {
    const installerPath = path.join(releaseDir, exeFile);
    const blockmapPath = `${installerPath}.blockmap`;
    if (installerNames && !isRegularNonemptyReleaseFile(installerPath)) {
      error(`Missing or invalid Windows installer ${exeFile}`);
      process.exit(1);
    }
    if (!fs.existsSync(blockmapPath) || installerNames && !isRegularNonemptyReleaseFile(blockmapPath)) {
      error(`Missing blockmap for ${exeFile}. Expected ${blockmapPath}`);
      process.exit(1);
    }
  }
}

function validateMacReleaseArtifacts(releaseDir, version, { requireUpdaterManifest = true } = {}) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const zipName = `${macArtifactStem}-${version}-mac-${arch}.zip`;
  const requiredFiles = [zipName, `${zipName}.blockmap`];
  // The admitted GitHub publisher derives YAML from the actual inspected hashes.
  if (requireUpdaterManifest) requiredFiles.push('latest-mac.yml');

  for (const fileName of requiredFiles) {
    const filePath = path.join(releaseDir, fileName);
    if (!fs.existsSync(filePath)) {
      error(`Missing macOS updater artifact: ${filePath}`);
      process.exit(1);
    }
  }
}

function getMissingMacNotarizationEnvVars(env = process.env) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(env.APPLE_NOTARY_PROFILE || '') ? [] : ['APPLE_NOTARY_PROFILE'];
}

function assertMacNotarizationCredentials() {
  if (process.platform !== 'darwin') {
    return;
  }

  const missingVars = getMissingMacNotarizationEnvVars();
  if (missingVars.length === 0) {
    return;
  }

  throw new Error(
    `macOS release packaging requires notarization credentials. Missing: ${missingVars.join(', ')}`
  );
}

function verifyMacCodeSigning(releaseDir) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const appPath = path.join(releaseDir, `mac-${arch}`, `${macProductName}.app`);
  if (!fs.existsSync(appPath)) {
    error(`Mac app bundle not found for signature verification: ${appPath}`);
    process.exit(1);
  }

  const args = ['--display', '--verbose=5', appPath];
  const result = spawnSync('codesign', args, {
    encoding: 'utf8',
    cwd: process.cwd(),
    env: process.env,
    maxBuffer: 4 * 1024 * 1024,
  });

  const output = `${result.stdout || ''}${result.stderr || ''}`;
  if (result.status !== 0) {
    error('Failed to run codesign verification on packaged app.');
    if (output) {
      log(output.trim());
    }
    process.exit(1);
  }

  if (/Signature=adhoc/i.test(output)) {
    error('Packaged mac app is ad-hoc signed. This build must be rejected.');
    process.exit(1);
  }

  if (/TeamIdentifier=not set/.test(output)) {
    error('Packaged mac app has no TeamIdentifier. This build must be rejected.');
    process.exit(1);
  }

  if (!/TeamIdentifier=/.test(output)) {
    error('Packaged mac app is missing signature metadata. This build must be rejected.');
    process.exit(1);
  }
}

function verifyMacNotarization(releaseDir) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const appPath = path.join(releaseDir, `mac-${arch}`, `${macProductName}.app`);
  if (!fs.existsSync(appPath)) {
    error(`Mac app bundle not found for notarization verification: ${appPath}`);
    process.exit(1);
  }

  const staplerResult = spawnSync('xcrun', ['stapler', 'validate', appPath], {
    encoding: 'utf8',
    cwd: process.cwd(),
    env: process.env,
    maxBuffer: 4 * 1024 * 1024,
  });
  const staplerOutput = `${staplerResult.stdout || ''}${staplerResult.stderr || ''}`.trim();
  if (staplerResult.status !== 0) {
    error('Packaged mac app failed notarization staple validation.');
    if (staplerOutput) {
      log(staplerOutput);
    }
    process.exit(1);
  }

  const spctlResult = spawnSync(
    '/usr/sbin/spctl',
    ['--assess', '--type', 'execute', '--verbose=4', appPath],
    {
      encoding: 'utf8',
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  const spctlOutput = `${spctlResult.stdout || ''}${spctlResult.stderr || ''}`.trim();
  if (spctlResult.status !== 0) {
    error('Packaged mac app failed Gatekeeper assessment.');
    if (spctlOutput) {
      log(spctlOutput);
    }
    process.exit(1);
  }

  if (/Unnotarized Developer ID/i.test(spctlOutput)) {
    error('Packaged mac app is signed but not notarized.');
    log(spctlOutput);
    process.exit(1);
  }
}


function generateReleaseNotes(version, { required = false } = {}) {
  log('Generating release notes...');
  let previousTag = null;
  try {
    previousTag = runGit('git describe --abbrev=0 --tags');
    log(`Previous tag detected: ${previousTag}`);
  } catch {
    log('No previous tag found; generating initial release notes');
  }

  const logRange = previousTag ? `${previousTag}..HEAD` : '';
  let rawCommits = '';
  try {
    const logCommand = logRange
      ? `git log ${logRange} --pretty=format:%s --no-merges`
      : 'git log --pretty=format:%s --no-merges';
    rawCommits = runGit(logCommand);
  } catch {
    rawCommits = '';
  }

  const commitLines = rawCommits
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);

  const sections = {
    Features: [],
    Fixes: [],
    Improvements: [],
    Documentation: [],
    Maintenance: [],
    Other: [],
  };

  const prefixMap = {
    feat: 'Features',
    feature: 'Features',
    fix: 'Fixes',
    hotfix: 'Fixes',
    perf: 'Improvements',
    refactor: 'Improvements',
    improvement: 'Improvements',
    docs: 'Documentation',
    doc: 'Documentation',
    chore: 'Maintenance',
    build: 'Maintenance',
    ci: 'Maintenance',
    test: 'Maintenance',
  };

  commitLines.forEach(line => {
    const match = line.match(/^([a-zA-Z]+)(\([^)]+\))?:\s*(.+)$/);
    const prefix = match ? match[1].toLowerCase() : null;
    const message = match ? match[3].trim() : line;
    const section = prefixMap[prefix] || 'Other';
    sections[section].push(message);
  });

  const orderedSections = [
    'Features',
    'Fixes',
    'Improvements',
    'Documentation',
    'Maintenance',
    'Other',
  ];

  const commitSha = runGit('git rev-parse --short HEAD');
  const compareLink =
    previousTag && commitSha
      ? `https://github.com/Aglit-AI/aglit-ai/compare/${previousTag}...${commitSha}`
      : null;

  let notes = '';
  if (required) {
    notes += '<!-- REQUIRED_UPDATE -->\n';
  }
  notes += `## Desktop App ${version}\n\n`;
  if (previousTag && compareLink) {
    notes += `Changes since [${previousTag}](${compareLink})\n\n`;
  }

  const hasCommits = commitLines.length > 0;
  if (!hasCommits) {
    notes += '_No code changes since the previous release._\n\n';
  } else {
    orderedSections.forEach(section => {
      const items = sections[section];
      if (!items.length) {
        return;
      }
      notes += `### ${section}\n`;
      items.forEach(item => {
        notes += `- ${item}\n`;
      });
      notes += '\n';
    });
  }

  notes += '### Build Info\n';
  notes += `- Source commit: ${commitSha}\n`;
  notes += `- Build date: ${new Date().toISOString()}\n`;

  const releaseDir = getReleaseDir();
  fs.mkdirSync(releaseDir, { recursive: true });
  const notesPath = path.join(releaseDir, 'release-notes.md');
  fs.writeFileSync(notesPath, notes.trim() + '\n', 'utf8');

  log(`Release notes written to ${notesPath}`);
  return { notesPath, previousTag, compareLink };
}

async function createGitHubRelease() {
  throw new Error('Direct installer uploads are disabled. Use pnpm --filter @aglit-ai/desktop-app release:github --platform mac|win, optionally with --release-dir <absolute-directory>. This target inspects the actual payload before upload and publishes through the release workflow.');
}


// A prepared entry is currently about 5-6 GiB. Retaining three can consume the
// entire free-space reserve on managed VMs before the isolated guest stage is
// created. One completed tree is sufficient for exact-lock dependency reuse;
// the active stage is retained separately below while its rollout is running.
const COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP = 1;


function readCommittedSourceManifest(manifestPath) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}


function isCommittedSourceCacheInUse(stageRoot) {
  const lockPath = `${stageRoot}.lock`;
  if (!fs.existsSync(lockPath)) return false;
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf8'));
    const pid = Number(owner?.pid);
    // Preserve initializing or unrecognized locks and every live process.
    if (!isPositiveInteger(pid) || processExists(pid)) return true;
    fs.rmSync(lockPath, { recursive: true, force: true });
    return false;
  } catch {
    return fs.existsSync(lockPath);
  }
}

function pruneCommittedSourcePayloads(committedSourceRoot, activeStageId) {
  if (!fs.existsSync(committedSourceRoot)) {
    return;
  }
  const stages = fs
    .readdirSync(committedSourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.endsWith('.lock'))
    .map(entry => {
      const stageRoot = path.join(committedSourceRoot, entry.name);
      return {
        entry,
        stageRoot,
        manifest: readCommittedSourceManifest(
          path.join(stageRoot, 'committed-source-manifest.json')
        ),
        mtimeMs: fs.statSync(stageRoot).mtimeMs,
      };
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  const retainedSources = new Set();
  const reusableStages = stages
    .filter(
      ({ entry, stageRoot, manifest }) =>
        entry.name.startsWith('cache-') &&
        (manifest?.status === 'completed' || manifest?.dependenciesStatus === 'completed') &&
        fs.existsSync(path.join(stageRoot, 'source', 'node_modules')) &&
        // Live stages are protected separately and do not consume this slot.
        // Check release artifacts only under the claimed stage lock below: a
        // dependency tree can contain hundreds of thousands of filesystem entries.
        !isCommittedSourceCacheInUse(stageRoot)
    )
    .sort(
      // A newer completed install remains reusable after a later build failure.
      // Preferring an older successful rollout here discarded the fresh lockfile's
      // dependencies at the next startup and forced another cold download/install.
      (left, right) =>
        Number(right.entry.name === activeStageId) - Number(left.entry.name === activeStageId) ||
        right.mtimeMs - left.mtimeMs
    );
  for (const { entry } of reusableStages.slice(0, COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP)) {
    retainedSources.add(entry.name);
  }
  let removed = 0;
  for (const { entry, stageRoot, manifest } of stages) {
    // Unknown or interrupted owners are not evidence of disposable payloads.
    // Preserve the explicitly selected stage even if its lock is temporarily absent.
    if (entry.name === activeStageId || retainedSources.has(entry.name) ||
        !['completed', 'failed'].includes(manifest?.status)) continue;
    // The retained dependency stage is not a deletion candidate. Avoid walking
    // its entire installed tree merely to decide to preserve it again.
    // Claim the same lock as installers before touching payloads. A check alone
    // races another deploy acquiring the stage between the check and deletion.
    if (isCommittedSourceCacheInUse(stageRoot)) continue;
    const lockPath = `${stageRoot}.lock`;
    try {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(
        path.join(lockPath, 'owner.json'),
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })
      );
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      if (hasReleaseArtifacts(stageRoot)) continue;
      const removalPaths = [
        path.join(stageRoot, 'source.tar'),
        path.join(stageRoot, '.pnpm-install-store'),
        // Cache hits predate the archive exclusions; strip their unused assets too.
        path.join(stageRoot, 'source', 'docs'),
        path.join(stageRoot, 'source', 'test-coverage-reports'),
      ];
      if (!retainedSources.has(entry.name)) removalPaths.push(path.join(stageRoot, 'source'));
      for (const child of fs.readdirSync(stageRoot)) {
        if (child.startsWith('.source-prune-')) removalPaths.push(path.join(stageRoot, child));
      }
      for (const target of removalPaths) {
        if (!fs.existsSync(target)) continue;
        fs.rmSync(target, { recursive: true, force: true });
        removed += 1;
      }
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }
  }
  if (removed) log(`Removed ${removed} stale committed-source payload(s) before continuing.`);
}

function canRetireCommittedSourceDependencies(stageRoot, manifest) {
  // This narrow maintenance mode admits only the original native pipeline
  // package graph. Source exports and every non-dependency payload remain.
  const sourceRoot = path.join(stageRoot, 'source');
  const modules = path.join(sourceRoot, 'node_modules');
  const uid = process.getuid?.();
  try {
    if (process.platform !== 'darwin' || !Number.isInteger(uid) || manifest?.schemaVersion !== 2 ||
        !/^[a-f0-9]{40}$/.test(manifest.sourceCommit || '') ||
        !/^[a-f0-9]{64}$/.test(manifest.cacheProvenanceHash || '') ||
        path.basename(stageRoot) !== `cache-${manifest.sourceCommit.slice(0, 12)}-${manifest.cacheProvenanceHash.slice(0, 16)}` ||
        manifest.sourceRoot !== sourceRoot || fs.realpathSync(sourceRoot) !== sourceRoot ||
        fs.realpathSync(modules) !== modules) return false;
    const graph = fs.lstatSync(modules);
    if (!graph.isDirectory() || graph.uid !== uid || graph.mode & 0o022) return false;
    const readOwned = (file, maximum) => {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const before = fs.fstatSync(fd);
        if (!before.isFile() || before.uid !== uid || before.nlink !== 1 || before.mode & 0o022 ||
            before.size <= 0 || before.size > maximum) throw Error('Unknown native dependency input');
        const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd);
        if (bytes.length !== before.size || after.ino !== before.ino || after.size !== before.size ||
            after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw Error('Dependency input changed');
        return bytes;
      } finally { fs.closeSync(fd); }
    };
    const metadata = JSON.parse(readOwned(path.join(modules, '.modules.yaml'), 4 * 1024 ** 2).toString('utf8'));
    if (!/^pnpm@(?:11|12)\.\d+\.\d+$/.test(metadata.packageManager || '') ||
        !path.isAbsolute(metadata.storeDir || '') || path.basename(metadata.storeDir) !== 'v11') return false;
    const privateStore = metadata.storeDir === path.join(stageRoot, '.pnpm-install-store', 'v11');
    if (privateStore) {
      // Original pnpm11 exports used a stage-local disposable install store.
      // Its later removal does not turn the terminal dependency graph into source.
      if (!/^pnpm@11\.\d+\.\d+$/.test(metadata.packageManager) ||
          metadata.nodeLinker !== 'hoisted' || metadata.virtualStoreDir !== '.pnpm' ||
          manifest.dependenciesStatus !== 'completed') return false;
      for (const location of [path.dirname(metadata.storeDir), metadata.storeDir]) {
        try {
          const store = fs.lstatSync(location);
          if (!store.isDirectory() || store.uid !== uid || store.mode & 0o022 ||
              fs.realpathSync(location) !== location) return false;
        } catch (error) { if (error.code !== 'ENOENT') return false; }
      }
    } else {
      if (path.basename(path.dirname(metadata.storeDir)) !== 'package-store' ||
          fs.realpathSync(metadata.storeDir) !== metadata.storeDir) return false;
      const store = fs.statSync(metadata.storeDir);
      if (!store.isDirectory() || store.uid !== uid || store.mode & 0o022) return false;
    }
    if (!/^[a-f0-9]{64}$/.test(manifest.sourceLockfileSha256 || '') ||
        crypto.createHash('sha256').update(readOwned(path.join(sourceRoot, 'pnpm-lock.yaml'), 32 * 1024 ** 2)).digest('hex') !== manifest.sourceLockfileSha256) return false;
    return true;
  } catch { return false; }
}

function committedSourceNativeReferencesClosed(stageRoot) {
  // A stopped installer lock is insufficient: preserve any native source cwd,
  // process argument, open file or mapping. Never print process/file inventories.
  if (process.platform !== 'darwin') return false;
  try {
    const snapshot = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
      timeout: 10000, maxBuffer: 8 * 1024 ** 2, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (snapshot.error || snapshot.status !== 0 || snapshot.stderr || !snapshot.stdout) return false;
    const rows = new Map();
    for (const line of snapshot.stdout.trim().split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!match) return false;
      rows.set(Number(match[1]), { parent: Number(match[2]), command: match[3] });
    }
    const ancestors = new Set([process.pid]);
    let parent = process.ppid;
    while (parent > 0 && !ancestors.has(parent)) {
      const row = rows.get(parent);
      if (!row) return false;
      ancestors.add(parent); parent = row.parent;
    }
    for (const [pid, row] of rows) if (!ancestors.has(pid) && row.command.includes(stageRoot)) return false;
    const native = spawnSync('/usr/sbin/lsof', ['-nP', '-Fpn'], {
      timeout: 45000, maxBuffer: 64 * 1024 ** 2, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (native.error || native.status !== 0 || native.stderr || !native.stdout) return false;
    let pid;
    for (const line of native.stdout.split('\n')) {
      if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
      else if (line.startsWith('n')) {
        const name = line.slice(1);
        if (!ancestors.has(pid) && (name === stageRoot || name.startsWith(stageRoot + '/'))) return false;
      }
    }
    return true;
  } catch { return false; }
}

function pruneCommittedSourceCacheForDiskPressure(committedSourceRoot, completedEntriesToKeep = 1, { dependenciesOnly = false } = {}) {
  if (!fs.existsSync(committedSourceRoot)) {
    return { removed: 0, retained: 0, skippedLocked: 0, retainedArtifacts: 0, skippedUnsettled: 0 };
  }
  const keepCount = Math.max(0, Number.parseInt(String(completedEntriesToKeep), 10) || 0);
  const stages = fs
    .readdirSync(committedSourceRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('cache-') && !entry.name.endsWith('.lock'))
    .map(entry => {
      const stageRoot = path.join(committedSourceRoot, entry.name);
      return {
        stageRoot,
        manifest: readCommittedSourceManifest(
          path.join(stageRoot, 'committed-source-manifest.json')
        ),
        mtimeMs: fs.statSync(stageRoot).mtimeMs,
      };
    })
    .sort(
      (left, right) =>
        Number(right.manifest?.status === 'completed') -
          Number(left.manifest?.status === 'completed') || right.mtimeMs - left.mtimeMs
    );
  let retained = 0;
  let removed = 0;
  let skippedLocked = 0;
  let retainedArtifacts = 0;
  let skippedUnsettled = 0;
  for (const { stageRoot } of stages) {
    if (isCommittedSourceCacheInUse(stageRoot)) {
      skippedLocked += 1;
      continue;
    }
    const lockPath = `${stageRoot}.lock`;
    try {
      fs.mkdirSync(lockPath);
      fs.writeFileSync(
        path.join(lockPath, 'owner.json'),
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })
      );
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      skippedLocked += 1;
      continue;
    }
    try {
      // Dependencies can finish before a build or publication settles. Refresh
      // the manifest under the installer lock; an old pre-lock sample cannot
      // authorize removing an interrupted or unrecognized owner's source.
      const currentManifest = readCommittedSourceManifest(
        path.join(stageRoot, 'committed-source-manifest.json')
      );
      if (!['completed', 'failed'].includes(currentManifest?.status)) {
        skippedUnsettled += 1;
        continue;
      }
      const sourceRoot = path.join(stageRoot, 'source');
      if (dependenciesOnly && !canRetireCommittedSourceDependencies(stageRoot, currentManifest)) {
        skippedUnsettled += 1;
        continue;
      }
      if (hasReleaseArtifacts(stageRoot)) { retainedArtifacts += 1; continue; }
      if (dependenciesOnly && !committedSourceNativeReferencesClosed(stageRoot)) {
        skippedUnsettled += 1;
        continue;
      }
      for (const unused of dependenciesOnly ? [] : [
        '.pnpm-install-store',
        'source.tar',
        'source/docs',
        'source/test-coverage-reports',
      ]) {
        fs.rmSync(path.join(stageRoot, unused), { recursive: true, force: true });
      }
      const retainCompleted =
        (currentManifest?.status === 'completed' || currentManifest?.dependenciesStatus === 'completed') &&
        fs.existsSync(path.join(sourceRoot, 'node_modules')) &&
        retained < keepCount;
      if (retainCompleted) {
        retained += 1;
        continue;
      }
      const payload = dependenciesOnly ? path.join(sourceRoot, 'node_modules') : sourceRoot;
      if (fs.existsSync(payload)) {
        // Refresh custody immediately before unlinking this exact closed graph.
        if (dependenciesOnly && (!canRetireCommittedSourceDependencies(stageRoot, currentManifest) ||
            !committedSourceNativeReferencesClosed(stageRoot))) {
          skippedUnsettled += 1;
          continue;
        }
        if (dependenciesOnly) {
          // Detach first so an interrupted unlink can never leave a partial
          // graph advertised at node_modules. Existing stale-source cleanup
          // already owns the .source-prune-* lifecycle after interruption.
          const id = crypto.randomUUID();
          const detached = path.join(stageRoot, `.source-prune-dependencies-${id}`);
          const before = fs.lstatSync(payload);
          const intent = { kind: 'committed-source-dependency-retirement-v1', sourceCommit: currentManifest.sourceCommit,
            sourceLockfileSha256: currentManifest.sourceLockfileSha256, sourceRoot, payload, detached,
            originalGraphInode: String(before.ino), originalGraphDevice: String(before.dev), ownerPid: process.pid };
          fs.writeFileSync(path.join(stageRoot, `dependency-retirement-${id}.intent.json`), JSON.stringify(intent), { flag: 'wx', mode: 0o600 });
          fs.renameSync(payload, detached);
          const moved = fs.lstatSync(detached);
          if (!moved.isDirectory() || moved.isSymbolicLink() || moved.ino !== before.ino || moved.dev !== before.dev) {
            throw Error('Detached dependency custody changed; preserve and inspect');
          }
          fs.rmSync(detached, { recursive: true, force: true });
          fs.writeFileSync(path.join(stageRoot, `dependency-retirement-${id}.completed.json`), JSON.stringify({ ...intent, completedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
        } else fs.rmSync(payload, { recursive: true, force: true });
        removed += 1;
      }
      if (!dependenciesOnly) fs.rmSync(path.join(stageRoot, 'source.tar'), { force: true });
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }
  }
  return { removed, retained, skippedLocked, retainedArtifacts, skippedUnsettled };
}

// Mac capture and retention helpers must match the overlaid shell driver tooling revision.
// Refresh these on cache hits too, so a removed/stale helper cannot survive validation.


async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Desktop asset build: --build-only [--no-bump] [--no-pull] [--skip-startup-cleanup] [--skip-checks] [--no-sign|--sign]. Install with aglit install; update with aglit update.');
    return;
  }
  const buildFlags = new Set(['--build-only', '--no-bump', '--no-pull', '--skip-startup-cleanup', '--skip-checks', '--no-sign', '--sign']);
  if (!args.includes('--build-only') || args.some(arg => !buildFlags.has(arg)))
    throw new Error('Use the native Desktop npm Pipeline for assets, aglit install for installation, and aglit update for updates.');
  const forceSign = args.includes('--sign') || (process.env.AGLIT_BUILD_ONLY_SIGN || '').trim() === '1';
  let noSign = args.includes('--no-sign') || !forceSign;
  if (process.platform === 'win32' && !noSign && (process.env.AGLIT_FORCE_WIN_SIGN || '').trim() !== '1') noSign = true;
  if (noSign) process.env.SKIP_CODE_SIGNING = '1';
  loadEnvFile();
  if (!fs.existsSync(PACKAGE_JSON_PATH)) throw new Error('Desktop package directory unavailable');
  prepareDeployWorkspaceDirs();
  try {
    registerDeployLockSignalHandlers();
    await acquireDeployLock();
    runDeployStartupCleanup({args, repoRoot:REPO_ROOT, stateDir:DEPLOY_STATE_DIR, pruneSources:pruneCommittedSourcePayloads, log});
    clearSkipPostdeployMarker();
    if (!args.includes('--no-pull')) syncWithOrigin(getCurrentBranch());
    if (!args.includes('--skip-checks')) await runChecks();
    const version = args.includes('--no-bump') ? getCurrentVersion() : bumpVersion('patch');
    const runSmokeTests = !args.includes('--skip-checks');
    await packageInstallers({noSign,version,runSmokeTests});
    if (runSmokeTests) await runPackagedSmokeTests({version});
    success(`Build-only complete! Packaged version ${version}.`);
    success(`Local artifacts: ${getReleaseDir()}`);
  } finally {
    releaseDeployLock();
  }
}

if (require.main === module) {
  main();
}

function releaseLocalHeavyDeployLease(env = process.env) {
  const signalPath = String(env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH || '').trim();
  if (!signalPath) return false;
  fs.writeFileSync(signalPath, 'desktop-local-build-complete\n');
  log('Released local heavy-deploy CPU lease before managed host uploads.');
  return true;
}

// Producing a Windows payload on its native trusted builder has no live rollout side effects.


module.exports = {
  main,
  runChecks,
  bumpVersion,
  buildApp,
  packageInstallers,
  createGitHubRelease,
  generateReleaseNotes,
  getTrackedWorkingTreeChanges,
  releaseLocalHeavyDeployLease,
  pruneCommittedSourcePayloads,
  pruneCommittedSourceCacheForDiskPressure,
};
