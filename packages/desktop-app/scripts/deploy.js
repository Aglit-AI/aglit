#!/usr/bin/env node

/**
 * Deployment script for desktop app
 * Builds installers and creates draft GitHub releases
 */

const { execSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Configuration
const DEFAULT_RELEASE_REPOS = {
  darwin: 'Aglit-AI/desktop-app-release-mac',
  win32: 'Aglit-AI/desktop-app-release-win',
  linux: 'Aglit-AI/desktop-app-release-linux',
};

const resolveReleaseRepo = () => {
  const platform = process.platform;
  const platformOverride =
    (platform === 'darwin' && process.env.AGLIT_RELEASE_REPO_MAC) ||
    (platform === 'win32' && process.env.AGLIT_RELEASE_REPO_WIN) ||
    (platform === 'linux' && process.env.AGLIT_RELEASE_REPO_LINUX);

  return (
    platformOverride ||
    process.env.AGLIT_RELEASE_REPO ||
    process.env.RELEASE_REPO ||
    DEFAULT_RELEASE_REPOS[platform] ||
    'Aglit-AI/desktop-app-release'
  );
};

const RELEASE_REPO = resolveReleaseRepo();
const PACKAGE_JSON_PATH = path.join(__dirname, '..', 'package.json');
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const GITHUB_RELEASE_ASSET_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const DEPLOY_LOCK_DIR = path.join(REPO_ROOT, '.deploy-locks');
const DEPLOY_LOCK_PATH = path.join(DEPLOY_LOCK_DIR, `desktop-app-deploy-${process.platform}.lock`);
const DEFAULT_DEPLOY_LOCK_STALE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_ASYNC_COMMAND_TIMEOUT_MS = 0;
const DEFAULT_RELEASE_UPLOAD_TIMEOUT_MS = 60 * 60 * 1000;
const RELEASE_SMOKE_BYPASS_FLAGS = [
  'AGLIT_SMOKE_REQUIRE_PROVIDER_LOGIN',
  'AGLIT_SMOKE_OAUTH_AUTO_COMPLETE',
  'AGLIT_SMOKE_REQUIRE_PROVIDER_CHAT_E2E',
  'AGLIT_SMOKE_REQUIRE_BROWSER_YAHOO_CANARY',
];

function resolveDeployLogDir() {
  const override = (process.env.AGLIT_DEPLOY_LOG_DIR || '').trim();
  if (override) {
    return path.isAbsolute(override) ? override : path.resolve(REPO_ROOT, override);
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
  const fallbackDir = path.join(REPO_ROOT, '.deploy-logs');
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
    return path.join(REPO_ROOT, 'release');
  }
  return path.isAbsolute(override) ? override : path.resolve(REPO_ROOT, override);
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

function parseOptionalInt(value, fallback = 0) {
  const parsed = Number.parseInt(String(value || '').trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function readEnvToggle(name, defaultValue = '1') {
  const raw = String(process.env[name] || '').trim();
  return raw === '' ? defaultValue : raw;
}

function assertReleaseSmokeBypassesDisabled({ buildOnly = false, securityScanOnly = false } = {}) {
  if (buildOnly || securityScanOnly) {
    return;
  }

  const bypassed = RELEASE_SMOKE_BYPASS_FLAGS.map(name => ({
    name,
    value: readEnvToggle(name, '1'),
  })).filter(entry => entry.value !== '1');

  if (bypassed.length === 0) {
    return;
  }

  error('Refusing release deploy: smoke canary bypass flags are set.');
  bypassed.forEach(({ name, value }) => error(`  - ${name}=${value}`));
  error('Set all release smoke toggles to 1 (or unset them) before deploying.');
  process.exit(1);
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

function readDeployLock() {
  if (!fs.existsSync(DEPLOY_LOCK_PATH)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(DEPLOY_LOCK_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeDeployLock(lockData) {
  fs.mkdirSync(DEPLOY_LOCK_DIR, { recursive: true });
  fs.writeFileSync(DEPLOY_LOCK_PATH, JSON.stringify(lockData, null, 2) + '\n', 'utf8');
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

function acquireDeployLock({ forceUnlock = false } = {}) {
  const staleMs = parseOptionalInt(
    process.env.AGLIT_DEPLOY_LOCK_STALE_MS,
    DEFAULT_DEPLOY_LOCK_STALE_MS
  );
  const existingLock = readDeployLock();
  if (existingLock) {
    const lockPid = Number(existingLock.pid);
    const lockStartedAtMs = Date.parse(existingLock.startedAt || '');
    const lockHeartbeatAtMs = Date.parse(existingLock.heartbeatAt || '');
    const lockRefMs = Number.isFinite(lockHeartbeatAtMs)
      ? lockHeartbeatAtMs
      : Number.isFinite(lockStartedAtMs)
        ? lockStartedAtMs
        : 0;
    const lockAgeMs = lockRefMs > 0 ? Date.now() - lockRefMs : Number.POSITIVE_INFINITY;
    const lockProcessAlive = processExists(lockPid);
    const lockIsStale = !lockProcessAlive || lockAgeMs > staleMs;

    if (!forceUnlock && !lockIsStale) {
      const lockSummary = [
        `pid=${existingLock.pid || 'unknown'}`,
        `startedAt=${existingLock.startedAt || 'unknown'}`,
        `heartbeatAt=${existingLock.heartbeatAt || 'unknown'}`,
        `host=${existingLock.hostname || 'unknown'}`,
      ].join(', ');
      error(`Another deploy is already running (${lockSummary}).`);
      error('If that process is gone, re-run with --force-unlock.');
      process.exit(1);
    }

    log(
      `Removing stale/existing deploy lock (forceUnlock=${forceUnlock ? 'yes' : 'no'}): ${DEPLOY_LOCK_PATH}`
    );
    try {
      fs.rmSync(DEPLOY_LOCK_PATH, { force: true });
    } catch {}
  }

  writeDeployLock({
    pid: process.pid,
    platform: process.platform,
    hostname: os.hostname(),
    cwd: process.cwd(),
    command: process.argv.join(' '),
    startedAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
  });
  DEPLOY_LOCK_HELD = true;
  startDeployLockHeartbeat();
  log(`Acquired deploy lock: ${DEPLOY_LOCK_PATH}`);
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

function logToFile(message) {
  if (FILE_LOGGING_DISABLED) {
    return;
  }

  ensureLogDir();
  const timestamp = new Date().toISOString();
  const logLine = `[${timestamp}] ${message}\n`;
  try {
    fs.appendFileSync(DEPLOY_LOG_PATH, logLine);
  } catch (error) {
    setFallbackDeployLogDir(
      `cannot append to ${quote(DEPLOY_LOG_PATH)} (${error?.code || 'unknown'})`
    );
    if (FILE_LOGGING_DISABLED) {
      return;
    }
    try {
      fs.appendFileSync(DEPLOY_LOG_PATH, logLine);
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
    fs.appendFileSync(DEPLOY_LOG_PATH, message);
  } catch (error) {
    setFallbackDeployLogDir(
      `cannot append raw to ${quote(DEPLOY_LOG_PATH)} (${error?.code || 'unknown'})`
    );
    if (FILE_LOGGING_DISABLED) {
      return;
    }
    try {
      fs.appendFileSync(DEPLOY_LOG_PATH, message);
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

function tryRun(command, options = {}) {
  log(`Running (optional): ${command}`);
  try {
    const result = execSync(command, {
      stdio: options.stdio || 'pipe',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: options.env || process.env,
      maxBuffer: 50 * 1024 * 1024,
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
  const argv = process.argv.slice(2);
  const envPreset =
    (process.env.AGLIT_ENV_PRESET || process.env.ENV_PRESET || '').trim().toLowerCase() ||
    (argv.includes('--prod') || argv.includes('--production') ? 'production' : '') ||
    (argv.includes('--dev') || argv.includes('--development') ? 'development' : '') ||
    // Deploys should default to production credentials to avoid accidentally using dev creds.
    (process.env.NODE_ENV === 'development' ? 'development' : 'production');

  const envVars = {};
  const loadedFiles = [];

  // 1. Load .env.shared first (contains APPLE_TEAM_ID, CSC_NAME, etc.)
  const sharedPath = path.join(__dirname, '..', '..', '..', '.env.shared');
  if (fs.existsSync(sharedPath)) {
    Object.assign(envVars, parseEnvFile(sharedPath));
    loadedFiles.push('.env.shared');
  }

  // 2. Load root env file (contains APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD).
  // For production deploys, do NOT fall back to dev env files (that can silently ship wrong creds).
  const rootEnvName = envPreset === 'development' ? '.env.development' : '.env.production';
  const rootEnvPath = path.join(__dirname, '..', '..', '..', rootEnvName);
  if (fs.existsSync(rootEnvPath)) {
    Object.assign(envVars, parseEnvFile(rootEnvPath));
    loadedFiles.push(`root ${rootEnvName}`);
  } else if (envPreset === 'production') {
    error(
      `Missing required ${rootEnvName} at repo root (${rootEnvPath}). Refusing to deploy with fallback env files.`
    );
    process.exit(1);
  }

  // 3. Load local .env.* (overrides)
  const localEnvName = envPreset === 'development' ? '.env.development' : '.env.production';
  const localEnvPath = path.join(__dirname, '..', localEnvName);
  if (fs.existsSync(localEnvPath)) {
    Object.assign(envVars, parseEnvFile(localEnvPath));
    loadedFiles.push(`local ${localEnvName}`);
  }

  if (loadedFiles.length > 0) {
    log(`Loaded environment from: ${loadedFiles.join(', ')}`);

    if (envVars.CSC_NAME && envVars.CSC_NAME.startsWith('Developer ID Application:')) {
      log('Using full Developer ID Application identity from CSC_NAME');
    }

    // Apply all loaded variables to process.env
    for (const [key, value] of Object.entries(envVars)) {
      process.env[key] = value;
    }

    // Verify notarization credentials
    const signingVars = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'CSC_NAME'];
    const setVars = signingVars.filter(v => envVars[v]);
    const missingVars = signingVars.filter(v => !envVars[v]);

    if (setVars.length > 0) {
      log(`Code signing variables set: ${setVars.join(', ')}`);
    }

    if (envVars['APPLE_ID'] && envVars['APPLE_APP_SPECIFIC_PASSWORD'] && envVars['APPLE_TEAM_ID']) {
      log('✅ All notarization credentials loaded');
    } else {
      log(`⚠️  Missing notarization credentials: ${missingVars.join(', ')}`);
      logToFile(`[WARN] Notarization may be skipped due to missing credentials`);
    }
  } else {
    log('No .env files found - code signing may be disabled');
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

function run(command, options = {}) {
  log(`Running: ${command}`);
  try {
    const result = execSync(command, {
      stdio: options.stdio || 'pipe',
      cwd: options.cwd || process.cwd(),
      encoding: 'utf8',
      env: options.env || process.env,
      maxBuffer: 50 * 1024 * 1024,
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

function terminateChildProcess(child) {
  if (!child || !isPositiveInteger(child.pid)) {
    return;
  }

  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
      return;
    }
  } catch {}

  try {
    child.kill('SIGKILL');
  } catch {}
}

function resolveAsyncCommandTimeoutMs(options = {}) {
  if (typeof options.timeoutMs === 'number' && options.timeoutMs >= 0) {
    return options.timeoutMs;
  }
  return parseOptionalInt(
    process.env.AGLIT_DEPLOY_COMMAND_TIMEOUT_MS,
    DEFAULT_ASYNC_COMMAND_TIMEOUT_MS
  );
}

function runAsync(command, options = {}) {
  log(`Running: ${command}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      cwd: options.cwd || process.cwd(),
      env: options.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timeoutMs = resolveAsyncCommandTimeoutMs(options);
    const commandLabel = options.label || command;
    const commandStartMs = Date.now();
    let timeoutTimer = null;

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        const elapsedMs = Date.now() - commandStartMs;
        error(
          `Command timed out after ${(elapsedMs / 1000).toFixed(1)}s (limit ${(
            timeoutMs / 1000
          ).toFixed(1)}s): ${commandLabel}`
        );
        terminateChildProcess(child);
      }, timeoutMs);
    }

    child.stdout.on('data', chunk => {
      const text = chunk.toString();
      stdout += text;
      if (!options.silent) {
        process.stdout.write(text);
      }
      logRawToFile(text);
    });

    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      if (!options.silent) {
        process.stderr.write(text);
      }
      logRawToFile(text);
    });

    child.on('error', err => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      error(`Command failed to start: ${command}`);
      error(err.message);
      reject(err);
    });

    child.on('close', code => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (timedOut) {
        reject(new Error(`Command timed out: ${commandLabel}`));
        return;
      }
      if (code === 0) {
        resolve(stdout);
        return;
      }
      error(`Command failed: ${command}`);
      if (stderr) {
        error(stderr.trim());
      }
      reject(new Error(`Command failed with exit code ${code}: ${command}`));
    });
  });
}

function parseUploadConcurrency() {
  const raw = Number.parseInt((process.env.AGLIT_RELEASE_UPLOAD_CONCURRENCY || '2').trim(), 10);
  if (!Number.isFinite(raw) || raw < 1) {
    return 2;
  }
  // Keep this bounded to avoid API throttling.
  return Math.min(raw, 4);
}

function parseReleaseUploadTimeoutMs() {
  const raw = parseOptionalInt(
    process.env.AGLIT_RELEASE_UPLOAD_TIMEOUT_MS,
    DEFAULT_RELEASE_UPLOAD_TIMEOUT_MS
  );
  if (!Number.isFinite(raw) || raw < 0) {
    return DEFAULT_RELEASE_UPLOAD_TIMEOUT_MS;
  }
  // Cap at 4 hours to avoid effectively infinite hangs.
  return Math.min(raw, 4 * 60 * 60 * 1000);
}

async function uploadAssetsInParallel(tagName, assetPaths, { concurrency, label } = {}) {
  if (!Array.isArray(assetPaths) || assetPaths.length === 0) {
    return;
  }

  const uploadablePaths = assetPaths.filter(assetPath => {
    try {
      if (!fs.existsSync(assetPath)) {
        log(`Skipping missing asset: ${assetPath}`);
        return false;
      }

      const { size } = fs.statSync(assetPath);
      if (size >= GITHUB_RELEASE_ASSET_MAX_BYTES) {
        const sizeMb = (size / (1024 * 1024)).toFixed(1);
        const limitMb = (GITHUB_RELEASE_ASSET_MAX_BYTES / (1024 * 1024)).toFixed(1);
        log(
          `Skipping oversized asset ${path.basename(assetPath)} (${sizeMb} MB >= ${limitMb} MB GitHub limit)`
        );
        return false;
      }
      return true;
    } catch (err) {
      log(`Skipping unreadable asset ${assetPath}: ${err.message}`);
      return false;
    }
  });

  if (uploadablePaths.length === 0) {
    return;
  }

  const workerCount = Math.max(1, Math.min(concurrency || 2, uploadablePaths.length));
  const uploadTimeoutMs = parseReleaseUploadTimeoutMs();
  log(
    `Uploading ${uploadablePaths.length} asset(s) with concurrency=${workerCount}, timeout=${(
      uploadTimeoutMs / 1000
    ).toFixed(0)}s per asset`
  );
  let cursor = 0;
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < uploadablePaths.length) {
      const index = cursor;
      cursor += 1;
      const assetPath = uploadablePaths[index];
      const name = path.basename(assetPath);
      if (label) {
        log(`Uploading ${label} ${name}...`);
      } else {
        log(`Uploading ${name}...`);
      }
      await runAsync(
        `gh release upload ${tagName} "${assetPath}" --repo ${RELEASE_REPO} --clobber`,
        {
          stdio: 'inherit',
          timeoutMs: uploadTimeoutMs,
          label: `gh release upload ${name}`,
        }
      );
    }
  });
  await Promise.all(workers);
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

function stopWindowsReleaseAglitProcesses(releaseDir) {
  if (process.platform !== 'win32') {
    return;
  }

  const normalizedReleaseDir = path.resolve(releaseDir).toLowerCase().replace(/\//g, '\\');
  const escapedReleaseDir = normalizedReleaseDir.replace(/'/g, "''");

  try {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        [
          `$releaseRoot = '${escapedReleaseDir}'`,
          '$killed = @()',
          '$targets = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {',
          "  $name = if ($_.Name) { $_.Name } else { '' }",
          "  if ($name -notlike 'Aglit AI*.exe' -and $name -notlike 'Aglit.AI-*.exe') { return $false }",
          "  $exePath = if ($_.ExecutablePath) { $_.ExecutablePath.ToLowerInvariant().Replace('/', '\\') } else { '' }",
          "  $cmdLine = if ($_.CommandLine) { $_.CommandLine.ToLowerInvariant().Replace('/', '\\') } else { '' }",
          '  (($exePath -and $exePath.Contains($releaseRoot)) -or ($cmdLine -and $cmdLine.Contains($releaseRoot)))',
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
      log(`Stopped canary/unpacked app processes for release cleanup: ${killed.join(', ')}`);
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
  try {
    return runGit('git symbolic-ref --short HEAD');
  } catch {
    return 'master';
  }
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
      run(`git pull --rebase --autostash origin ${branch}`);
    } else if (Number.isFinite(ahead) && ahead > 0) {
      log(`Local ${branch} is ahead of origin/${branch} by ${ahead} commit(s).`);
    } else {
      log(`Local ${branch} is up to date with origin/${branch}.`);
    }
  } catch (err) {
    log(`⚠️  Unable to compare with origin/${branch}. Continuing without sync.`);
  }
}

function isLikelyGitLfsPointerFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(64);
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.slice(0, bytes).toString('utf8');
      return head.startsWith('version https://git-lfs.github.com/spec/v1');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function ensureKokoroModelsAvailableViaGitLfs() {
  if (process.platform !== 'darwin') {
    return;
  }

  const relDir = 'packages/desktop-app/resources/kokoro-mlx/models';
  const absDir = path.join(REPO_ROOT, relDir);
  const modelFile = path.join(absDir, 'kokoro-v1_0.safetensors');
  const voicesFile = path.join(absDir, 'voices.npz');

  // If the files are missing or still LFS pointers, pull them. These are used to
  // generate the runtime assets (tts-model.safetensors, tts-voices.npz) on deploy.
  const needsPull =
    !fs.existsSync(modelFile) ||
    !fs.existsSync(voicesFile) ||
    isLikelyGitLfsPointerFile(modelFile) ||
    isLikelyGitLfsPointerFile(voicesFile);

  if (!needsPull) {
    return;
  }

  log('📥 Kokoro MLX models appear missing/unfetched; running git-lfs pull...');
  try {
    run('git lfs version', { silent: true });
  } catch {
    throw new Error(
      'git-lfs is required to fetch Kokoro MLX models for deploy.\n' +
        'Install: brew install git-lfs && git lfs install'
    );
  }

  // Pull just the Kokoro model directory to keep this fast.
  run(`git lfs pull --include=${quote(`${relDir}/*`)} --exclude=""`, { stdio: 'inherit' });

  if (
    !fs.existsSync(modelFile) ||
    !fs.existsSync(voicesFile) ||
    isLikelyGitLfsPointerFile(modelFile) ||
    isLikelyGitLfsPointerFile(voicesFile)
  ) {
    throw new Error(
      'Kokoro MLX models are still not available after git lfs pull.\n' +
        `Expected real files at:\n  - ${modelFile}\n  - ${voicesFile}\n` +
        'If these are tracked by LFS, ensure the remote has LFS objects and your token has access.'
    );
  }
}

function collectVenvManifestPaths() {
  const venvRoot = path.join(__dirname, '..', 'resources', 'python-venvs');
  if (!fs.existsSync(venvRoot)) {
    return [];
  }
  const entries = fs.readdirSync(venvRoot, { withFileTypes: true });
  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(venvRoot, entry.name, 'manifest.json'))
    .filter(manifestPath => fs.existsSync(manifestPath));
}

function collectRuntimeAssetMappings() {
  const mappings = [];
  const venvRoot = path.join(__dirname, '..', 'resources', 'python-venvs', process.platform);
  const manifestPath = path.join(venvRoot, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const bundles = Array.isArray(manifest.bundles) ? manifest.bundles : [];
      for (const bundle of bundles) {
        const sourcePath = path.join(venvRoot, bundle.archive);
        if (!fs.existsSync(sourcePath)) {
          continue;
        }
        mappings.push({
          source: sourcePath,
          name: bundle.asset || bundle.archive,
        });
      }
    } catch (error) {
      log(`⚠️  Failed to read venv manifest for runtime assets: ${error.message}`);
    }
  }

  if (process.platform === 'darwin') {
    const MIN_MODEL_BYTES = 50 * 1024 * 1024; // ~327MB expected
    const MIN_VOICES_BYTES = 1 * 1024 * 1024; // ~28MB expected

    const isLikelyGitLfsPointer = filePath => {
      try {
        const fd = fs.openSync(filePath, 'r');
        try {
          const buf = Buffer.alloc(64);
          const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
          const head = buf.slice(0, bytes).toString('utf8');
          return head.startsWith('version https://git-lfs.github.com/spec/v1');
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        return false;
      }
    };

    const isValidKokoroFile = (filePath, minBytes) => {
      try {
        if (!fs.existsSync(filePath)) return false;
        const size = fs.statSync(filePath).size;
        if (size < minBytes) return false;
        if (isLikelyGitLfsPointer(filePath)) return false;
        return true;
      } catch {
        return false;
      }
    };

    // Prefer real model files from a local source directory over repo resources, because
    // repo resources may contain Git LFS pointer files.
    const resolveHomePath = input => {
      if (!input) return input;
      if (input === '~') return os.homedir();
      if (input.startsWith('~/')) return path.join(os.homedir(), input.slice(2));
      return input;
    };

    const envSource = resolveHomePath(process.env.AGLIT_KOKORO_MLX_MODEL_SOURCE);
    const prodUserData =
      resolveHomePath(process.env.AGLIT_USER_DATA_PATH) ||
      path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');
    const devUserData = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');

    const candidates = [
      envSource,
      path.join(prodUserData, 'models', 'kokoro'),
      path.join(devUserData, 'models', 'kokoro'),
      path.join(__dirname, '..', 'resources', 'kokoro-mlx', 'models'),
    ].filter(Boolean);

    let selectedDir = null;
    for (const candidate of candidates) {
      const modelPath = path.join(candidate, 'kokoro-v1_0.safetensors');
      const voicesPath = path.join(candidate, 'voices.npz');
      if (
        isValidKokoroFile(modelPath, MIN_MODEL_BYTES) &&
        isValidKokoroFile(voicesPath, MIN_VOICES_BYTES)
      ) {
        selectedDir = candidate;
        break;
      }
    }

    if (selectedDir) {
      const kokoroModel = path.join(selectedDir, 'kokoro-v1_0.safetensors');
      const kokoroVoices = path.join(selectedDir, 'voices.npz');
      mappings.push({ source: kokoroModel, name: 'tts-model.safetensors' });
      mappings.push({ source: kokoroVoices, name: 'tts-voices.npz' });
    } else {
      log(
        '⚠️  Kokoro MLX model files not found (or invalid/LFS pointers). Skipping Kokoro runtime assets.'
      );
      log('    Provide valid files via:');
      log('      - AGLIT_KOKORO_MLX_MODEL_SOURCE=/path/to/models');
      log('      - or ensure they exist in ~/Library/Application Support/Aglit AI/models/kokoro');
    }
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

function assertRequiredRuntimeAssets(mappings) {
  if (process.platform !== 'darwin') {
    return;
  }

  if ((process.env.AGLIT_ALLOW_MISSING_KOKORO_MLX_ASSETS || '').trim() === '1') {
    return;
  }

  const required = ['tts-model.safetensors', 'tts-voices.npz'];
  const present = new Set(mappings.map(m => m.name));
  const missing = required.filter(name => !present.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Missing required macOS Kokoro MLX runtime assets: ${missing.join(', ')}.\n` +
        'These are used by ensureKokoroMLXModels() to bootstrap TTS on Apple Silicon.\n' +
        'Fix: ensure Kokoro model files exist locally so beforePack can bundle them into ' +
        '`packages/desktop-app/resources/kokoro-mlx/models/`, then re-run deploy.\n' +
        'Hints:\n' +
        '- Put files in ~/Library/Application Support/Aglit AI/models/kokoro (or (Dev))\n' +
        '- Or set AGLIT_KOKORO_MLX_MODEL_SOURCE to a folder containing kokoro-v1_0.safetensors and voices.npz\n' +
        'Override (not recommended): set AGLIT_ALLOW_MISSING_KOKORO_MLX_ASSETS=1'
    );
  }

  // Also validate size/content so we don't upload Git LFS pointers or truncated files.
  const MIN_MODEL_BYTES = 50 * 1024 * 1024;
  const MIN_VOICES_BYTES = 1 * 1024 * 1024;
  const isLikelyGitLfsPointer = filePath => {
    try {
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(64);
        const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
        const head = buf.slice(0, bytes).toString('utf8');
        return head.startsWith('version https://git-lfs.github.com/spec/v1');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  };
  const mappingByName = new Map(mappings.map(m => [m.name, m.source]));
  const modelPath = mappingByName.get('tts-model.safetensors');
  const voicesPath = mappingByName.get('tts-voices.npz');
  const validateFile = (label, filePath, minBytes) => {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error(`Missing Kokoro runtime asset source for ${label}: ${filePath || '(unset)'}`);
    }
    const size = fs.statSync(filePath).size;
    if (size < minBytes) {
      throw new Error(`Kokoro runtime asset ${label} is too small (${size} bytes): ${filePath}`);
    }
    if (isLikelyGitLfsPointer(filePath)) {
      throw new Error(`Kokoro runtime asset ${label} appears to be a Git LFS pointer: ${filePath}`);
    }
  };
  validateFile('tts-model.safetensors', modelPath, MIN_MODEL_BYTES);
  validateFile('tts-voices.npz', voicesPath, MIN_VOICES_BYTES);
}

function ensureTag(tagName) {
  let tagExists = false;
  try {
    runGit(`git rev-parse ${tagName}`);
    tagExists = true;
  } catch {
    tagExists = false;
  }

  if (tagExists) {
    const tagCommit = runGit(`git rev-list -n 1 ${tagName}`);
    const headCommit = runGit('git rev-parse HEAD');
    if (tagCommit === headCommit) {
      log(`Tag ${tagName} already exists and points to HEAD. Skipping tag creation.`);
      return;
    }
    error(`Tag ${tagName} already exists and points to ${tagCommit}.`);
    error('Delete the tag or bump the version before deploying.');
    process.exit(1);
  }

  run(`git tag ${tagName}`);
}

function getCurrentVersion() {
  const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  return packageJson.version;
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
      isWindows ? ['/d', '/s', '/c', command] : ['-c', command],
      {
        cwd: options.cwd || process.cwd(),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let stderr = '';
    child.stderr.on('data', data => {
      stderr += data.toString();
    });

    child.on('close', code => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      if (code === 0) {
        resolve({ name, elapsed });
      } else {
        reject(new Error(`${name} failed (${elapsed}s):\n${stderr}`));
      }
    });
  });
}

async function runChecks() {
  log('Running pre-build checks...');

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
        log('Consider committing or stashing changes before deploying.');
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
    // Build dist/ outputs for packages that publish type entrypoints from dist.
    // Use `pnpm exec` to avoid triggering the types prebuild hook (branding assets).
    run('pnpm --filter @aglit-ai/types exec tsc', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/sdk run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/published-agents run build', { cwd: REPO_ROOT });
    run('pnpm --filter @aglit-ai/crypto run build', { cwd: REPO_ROOT });
    success('Workspace dependency builds completed');
  } catch (err) {
    error(`Workspace dependency build failed: ${err.message}`);
    process.exit(1);
  }

  // Run all checks in parallel for faster execution
  log('Running lint and type checks in parallel...');
  const desktopAppDir = path.join(__dirname, '..');
  const checks = [
    runCheckAsync('ESLint (frontend)', 'pnpm exec eslint src --ext .ts,.tsx,.js,.jsx --quiet', {
      cwd: desktopAppDir,
    }),
    runCheckAsync(
      'ESLint (API)',
      'pnpm exec eslint api/src --ext .ts --quiet --no-config-lookup --config api/eslint.config.mjs',
      { cwd: desktopAppDir }
    ),
    runCheckAsync('TypeScript (frontend)', 'pnpm exec tsc --noEmit', { cwd: desktopAppDir }),
    runCheckAsync('TypeScript (electron/API)', 'pnpm exec tsc -p tsconfig.electron.json --noEmit', {
      cwd: desktopAppDir,
    }),
  ];

  try {
    const results = await Promise.all(checks);
    results.forEach(({ name, elapsed }) => {
      success(`${name} passed (${elapsed}s)`);
    });
    success('All pre-build checks passed');
  } catch (err) {
    error(err.message);
    process.exit(1);
  }
}

function buildApp() {
  log('Building application...');

  // Clean dist folder first to prevent stale asset issues
  log('Cleaning dist folder...');
  run('pnpm run clean:dist');

  // Build desktop app
  run('pnpm run build');

  // Validate DI container to catch circular dependency issues
  log('Validating DI container...');
  run('pnpm run validate:di');

  // Validate dist assets match index.html references
  log('Validating dist assets...');
  run('pnpm run validate:dist');

  success('Application built and validated successfully');
}

const FORBIDDEN_BUNDLED_ENV_FILES = [
  '.env',
  '.env.production',
  '.env.development',
  '.env.macos',
  '.env.production.macos',
  '.env.development.macos',
];

const HIGH_RISK_ENV_KEY_REGEXES = [
  /(?:^|_)(?:SECRET|TOKEN|PASSWORD)(?:$|_)/i,
  /PRIVATE_KEY/i,
  /DATABASE_URL/i,
  /^API_KEY$/i,
  /^AGLIT_.*API_KEY$/i,
];

const HIGH_RISK_ENV_KEYS = new Set([
  'APPLE_APP_SPECIFIC_PASSWORD',
  'GOOGLE_CLIENT_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'GCP_KMS_KEY_URI',
  'GCP_SIGNING_CERT_PATH',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
]);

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
];

function extractEnvKeysFromText(text) {
  if (!text) {
    return [];
  }

  const keys = new Set();
  const lines = String(text).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) {
      keys.add(match[1]);
    }
  }
  return [...keys];
}

function detectHighRiskEnvKeys(keys) {
  const hits = [];
  for (const key of keys) {
    if (HIGH_RISK_ENV_KEYS.has(key)) {
      hits.push(key);
      continue;
    }
    for (const regex of HIGH_RISK_ENV_KEY_REGEXES) {
      if (regex.test(key)) {
        hits.push(key);
        break;
      }
    }
  }
  return [...new Set(hits)];
}

function listZipEntries(zipPath) {
  if (!fs.existsSync(zipPath)) {
    return [];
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
    log(`⚠️ Unable to list zip entries (${zipPath}): ${err.message}`);
    return [];
  }
}

function readZipEntryText(zipPath, entryName) {
  if (!fs.existsSync(zipPath) || !entryName) {
    return null;
  }

  try {
    const content = execSync(`unzip -p ${quote(zipPath)} ${quote(entryName)}`, {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return content || '';
  } catch (err) {
    // If it's binary or unreadable, ignore; we only care about text env content.
    return null;
  }
}

function looksLikeEnvFileName(fileName) {
  if (!fileName) {
    return false;
  }

  const base = fileName.split('/').pop() || fileName;
  return base === '.env' || base.startsWith('.env.');
}

function looksLikeForbiddenCredentialFileName(fileName) {
  if (!fileName) {
    return false;
  }
  const base = fileName.split('/').pop() || fileName;
  return FORBIDDEN_BUNDLED_CREDENTIAL_FILENAMES.includes(base);
}

function scanZipForLeakedEnvCredentials(zipPath) {
  const entries = listZipEntries(zipPath);
  if (entries.length === 0) {
    return { leaked: false, findings: [] };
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
    if (!looksLikeEnvFileName(entry)) continue;

    const text = readZipEntryText(zipPath, entry);
    if (text == null) {
      continue;
    }

    const keys = extractEnvKeysFromText(text);
    const highRiskKeys = detectHighRiskEnvKeys(keys);
    if (highRiskKeys.length > 0) {
      findings.push({ entry, highRiskKeys });
    }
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
    'Aglit AI.app',
    'Contents',
    'Resources'
  );
  const diskEnvFiles = FORBIDDEN_BUNDLED_ENV_FILES.filter(fileName =>
    fs.existsSync(path.join(appResourcesDir, fileName))
  );

  if (diskEnvFiles.length > 0) {
    error(
      `Security check failed: bundled app contains forbidden env files: ${diskEnvFiles.join(', ')}`
    );
    error(`Bundle path: ${appResourcesDir}`);
    process.exit(1);
  }

  // Block obviously credential-like files from being shipped in app resources.
  try {
    const resourceEntries = fs.readdirSync(appResourcesDir, { withFileTypes: true });
    const forbiddenExtHits = resourceEntries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => FORBIDDEN_BUNDLED_CREDENTIAL_EXTENSIONS.includes(path.extname(name)));

    const forbiddenNameHits = resourceEntries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .filter(name => FORBIDDEN_BUNDLED_CREDENTIAL_FILENAMES.includes(name));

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
  } catch (err) {
    log(`⚠️ Unable to scan app resources dir (${appResourcesDir}): ${err.message}`);
  }

  if (!fs.existsSync(releaseDir)) {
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
        if (finding.highRiskKeys) {
          error(`    - ${finding.entry}: ${finding.highRiskKeys.join(', ')}`);
        } else if (finding.forbiddenFileName) {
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
    'Aglit AI.app',
    'Contents',
    'Resources'
  );
  const appAsarPath = path.join(resourcesDir, 'app.asar');

  // These should never appear in production artifacts.
  const needles = [
    '/Users/allen/',
    'allen@',
    'Library/Application Support/Aglit AI (Dev)/agents/',
    'Library/Application Support/Aglit AI/agents/',
  ];

  if (!fs.existsSync(appAsarPath)) {
    log(`⚠️ Unable to run personal identifier scan: missing ${appAsarPath}`);
    return;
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

async function packageInstallers({ noSign = false, version = '' } = {}) {
  // Determine target based on platform
  const platform = process.platform;
  const targets =
    platform === 'darwin' ? ['--mac'] : platform === 'win32' ? ['--win'] : ['--linux'];
  const platformName = platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows' : 'Linux';

  log(
    `Packaging installers for ${platformName}${noSign ? ' (signing/notarization skipped)' : ''}...`
  );
  const packageStartMs = Date.now();
  log(`⏱️ Packaging start: ${new Date(packageStartMs).toISOString()}`);

  // Clean release directory
  let releaseDir = getReleaseDir();
  if (process.platform === 'win32' && process.env.AGLIT_DEPLOY_KILL_APP === '1') {
    // Best-effort: stop only canary/unpacked app instances under the release dir.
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

  const env = { ...process.env };
  if (noSign) {
    env.APPLE_SKIP_NOTARIZE = '1';
    env.SKIP_CODE_SIGNING = '1';
    env.CSC_FOR_PULL_REQUEST = 'true';
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  }

  run(`pnpm run package -- ${targets.join(' ')}`, { env, stdio: 'inherit' });

  if (platform === 'darwin' && version) {
    assertNoBundledEnvFiles({ releaseDir, version });
    await assertNoPersonalIdentifiers({ releaseDir });
  }

  // Ensure Windows differential update artifacts exist (blockmaps).
  if (platform === 'win32') {
    ensureWindowsBlockmaps(releaseDir);
    validateWindowsReleaseArtifacts(releaseDir);
  }
  if (platform === 'darwin') {
    validateMacReleaseArtifacts(releaseDir, version);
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
      const appBundlePath = path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
      const dmgPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.dmg`);
      const dmgBlockmapPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.dmg.blockmap`);
      const zipPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.zip`);
      const zipBlockmapPath = path.join(releaseDir, `Aglit.AI-${version}-mac-${arch}.zip.blockmap`);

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

function assertPackagedCodexCliBootstrap(resourcesRoot) {
  const runtimeNodePath = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'dist-electron',
    'runtime',
    process.platform === 'win32' ? 'node.exe' : 'node'
  );
  const codexEntryPath = path.join(
    resourcesRoot,
    'app.asar.unpacked',
    'node_modules',
    '@openai',
    'codex',
    'bin',
    'codex.js'
  );

  if (!fs.existsSync(runtimeNodePath)) {
    error(`Smoke tests: packaged runtime node missing at ${runtimeNodePath}`);
    process.exit(1);
  }
  if (!fs.existsSync(codexEntryPath)) {
    error(`Smoke tests: packaged codex entry missing at ${codexEntryPath}`);
    process.exit(1);
  }

  const result = spawnSync(runtimeNodePath, [codexEntryPath, '--version'], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });

  if (result.error) {
    error(`Smoke tests: packaged codex bootstrap errored: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    const stdout = (result.stdout || '').trim();
    const stderr = (result.stderr || '').trim();
    error(`Smoke tests: packaged codex bootstrap failed (exit=${result.status})`);
    if (stdout) {
      error(`stdout: ${stdout}`);
    }
    if (stderr) {
      error(`stderr: ${stderr}`);
    }
    process.exit(1);
  }

  const versionOutput = ((result.stdout || '') + (result.stderr || '')).trim();
  success(`Verified packaged Codex CLI bootstrap${versionOutput ? ` (${versionOutput})` : ''}`);
}

async function runPackagedSmokeTests({ version }) {
  const releaseDir = getReleaseDir();
  const runtimeAssetsDir = path.join(releaseDir, 'runtime-assets');
  // Smoke tests run before GitHub release upload. Stage runtime assets locally first
  // so prod-deps can extract bundled venv archives from file:// paths instead of
  // probing unpublished release URLs.
  if (!fs.existsSync(runtimeAssetsDir)) {
    const runtimeMappings = collectRuntimeAssetMappings();
    const stagedRuntimeAssets = stageRuntimeAssets(releaseDir, runtimeMappings);
    if (stagedRuntimeAssets.length > 0) {
      log(
        `Staged ${stagedRuntimeAssets.length} runtime assets for smoke tests: ${runtimeAssetsDir}`
      );
    }
  }
  const runtimeAssetBaseUrl = fs.existsSync(runtimeAssetsDir)
    ? toFileUrlPath(runtimeAssetsDir)
    : '';

  const env = { ...process.env };
  if (runtimeAssetBaseUrl) {
    env.AGLIT_RUNTIME_ASSET_BASE_URL = runtimeAssetBaseUrl;
  }
  let resourcesRootForSmoke = '';

  if (process.platform === 'darwin') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const appPath = path.join(releaseDir, `mac-${arch}`, 'Aglit AI.app');
    const resourcesRoot = path.join(appPath, 'Contents', 'Resources');
    const execPath = path.join(appPath, 'Contents', 'MacOS', 'Aglit AI');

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
    resourcesRootForSmoke = resourcesRoot;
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
    resourcesRootForSmoke = resourcesRoot;
  } else {
    // Linux support can vary by target output; best-effort using linux-unpacked if present.
    const unpackedDir = path.join(releaseDir, 'linux-unpacked');
    const resourcesRoot = path.join(unpackedDir, 'resources');
    if (!fs.existsSync(resourcesRoot)) {
      error(`Smoke tests: expected linux-unpacked resources missing at ${resourcesRoot}`);
      process.exit(1);
    }
    env.AGLIT_SMOKE_APP_RESOURCES_ROOT = resourcesRoot;
    resourcesRootForSmoke = resourcesRoot;
  }

  assertPackagedCodexCliBootstrap(resourcesRootForSmoke);

  log('Running packaged production smoke tests (prod-deps + prod-canary)...');
  run('pnpm run smoke:prod-release', { env, stdio: 'inherit' });
  success('Packaged production smoke tests passed');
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

function ensureWindowsBlockmaps(releaseDir) {
  if (process.platform !== 'win32') {
    return;
  }

  if (!fs.existsSync(releaseDir)) {
    error(`Release directory not found: ${releaseDir}`);
    process.exit(1);
  }

  const appBuilderPath = resolveAppBuilderPath();
  if (!appBuilderPath) {
    error('Missing app-builder binary. Run pnpm install to restore app-builder-bin.');
    process.exit(1);
  }

  const exeFiles = fs.readdirSync(releaseDir).filter(file => file.toLowerCase().endsWith('.exe'));

  if (exeFiles.length === 0) {
    error(`No Windows installer .exe found in ${releaseDir}`);
    process.exit(1);
  }

  for (const exeFile of exeFiles) {
    const exePath = path.join(releaseDir, exeFile);
    const blockmapPath = `${exePath}.blockmap`;
    if (fs.existsSync(blockmapPath)) {
      continue;
    }
    log(`Generating blockmap for ${exeFile}...`);
    run(`"${appBuilderPath}" blockmap --input "${exePath}" --output "${blockmapPath}"`, {
      stdio: 'inherit',
    });
  }
}

function validateWindowsReleaseArtifacts(releaseDir) {
  if (process.platform !== 'win32') {
    return;
  }

  const latestPath = path.join(releaseDir, 'latest.yml');
  if (!fs.existsSync(latestPath)) {
    error(`Missing latest.yml in release directory: ${releaseDir}`);
    process.exit(1);
  }

  const exeFiles = fs.readdirSync(releaseDir).filter(file => file.toLowerCase().endsWith('.exe'));
  for (const exeFile of exeFiles) {
    const blockmapPath = path.join(releaseDir, `${exeFile}.blockmap`);
    if (!fs.existsSync(blockmapPath)) {
      error(`Missing blockmap for ${exeFile}. Expected ${blockmapPath}`);
      process.exit(1);
    }
  }
}

function validateMacReleaseArtifacts(releaseDir, version) {
  if (process.platform !== 'darwin') {
    return;
  }

  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const zipName = `Aglit.AI-${version}-mac-${arch}.zip`;
  const requiredFiles = [zipName, `${zipName}.blockmap`, 'latest-mac.yml'];

  for (const fileName of requiredFiles) {
    const filePath = path.join(releaseDir, fileName);
    if (!fs.existsSync(filePath)) {
      error(`Missing macOS updater artifact: ${filePath}`);
      process.exit(1);
    }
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

async function createGitHubRelease(version, notesFilePath, options = {}) {
  log('Creating GitHub release...');
  const publish = options.publish !== false;

  const tagName = `v${version}`;
  const releaseName = `Desktop App v${version}`;
  const releaseDir = getReleaseDir();

  let resolvedNotesPath = notesFilePath;
  if (!resolvedNotesPath || !fs.existsSync(resolvedNotesPath)) {
    const fallbackBody = `
## Desktop App Release ${version}

Automated release created from manual deployment.

### Installation
- **macOS**: Download and install the .dmg file
- **Windows**: Download and run the .exe installer
- **Linux**: Download and run the .AppImage file
`.trim();
    const fallbackDir = getReleaseDir();
    fs.mkdirSync(fallbackDir, { recursive: true });
    resolvedNotesPath = path.join(fallbackDir, 'release-notes.md');
    fs.writeFileSync(resolvedNotesPath, fallbackBody + '\n', 'utf8');
  }

  const releaseArguments = `--repo ${RELEASE_REPO} --title "${releaseName}" --draft --notes-file "${resolvedNotesPath}"`;
  const releaseExists = tryRun(`gh release view ${tagName} --repo ${RELEASE_REPO}`, {
    silent: true,
  });

  if (releaseExists) {
    log(`Release ${tagName} already exists. Updating notes...`);
    run(`gh release edit ${tagName} ${releaseArguments}`, { stdio: 'inherit' });
  } else {
    run(`gh release create ${tagName} ${releaseArguments}`, { stdio: 'inherit' });
  }

  // Upload installer files
  if (fs.existsSync(releaseDir)) {
    const files = fs.readdirSync(releaseDir);
    const installerFiles = files.filter(file => {
      const lower = file.toLowerCase();
      if (process.platform === 'darwin') {
        return (
          lower.endsWith('.dmg') ||
          lower.endsWith('.zip') ||
          lower.endsWith('.zip.blockmap') ||
          lower === 'latest-mac.yml' ||
          lower.endsWith('latest-mac.yml')
        );
      }
      return (
        lower.endsWith('.dmg') ||
        lower.endsWith('.zip') ||
        lower.endsWith('.zip.blockmap') ||
        lower.endsWith('.exe.blockmap') ||
        lower.endsWith('.exe') ||
        lower.endsWith('.appimage') ||
        lower.endsWith('.yml')
      );
    });

    const uploadConcurrency = parseUploadConcurrency();
    const installerPaths = installerFiles.map(file => path.join(releaseDir, file));

    await uploadAssetsInParallel(tagName, installerPaths, {
      concurrency: uploadConcurrency,
      label: 'installer',
    });

    const runtimeMappings = collectRuntimeAssetMappings();
    assertRequiredRuntimeAssets(runtimeMappings);
    const stagedRuntimeAssets = stageRuntimeAssets(releaseDir, runtimeMappings);
    await uploadAssetsInParallel(tagName, stagedRuntimeAssets, {
      concurrency: uploadConcurrency,
      label: 'runtime asset',
    });
  }

  if (publish) {
    // GitHub draft releases use an "untagged-..." prefix in download URLs.
    // Runtime assets are version-addressed, so publish after upload.
    run(`gh release edit ${tagName} --draft=false --repo ${RELEASE_REPO}`, { stdio: 'inherit' });
    success(`GitHub release created: https://github.com/${RELEASE_REPO}/releases/tag/${tagName}`);
  } else {
    log(`Release assets uploaded to draft ${tagName}; publish deferred until smoke checks finish.`);
  }

  return {
    tagName,
    version,
    url: `https://github.com/${RELEASE_REPO}/releases/tag/${tagName}`,
    published: publish,
  };
}

function commitAndPush(version) {
  log('Committing version bump...');

  // Commit the version bump
  const manifestPaths = collectVenvManifestPaths();
  const packageRoot = path.join(__dirname, '..');
  const packageJsonRel = path.relative(process.cwd(), path.join(packageRoot, 'package.json'));
  run(`git add ${quote(packageJsonRel)}`);

  for (const manifestPath of manifestPaths) {
    const relPath = path.relative(process.cwd(), manifestPath);
    // Manifest files may live under ignored directories; force-add them when present.
    tryRun(`git add -f ${quote(relPath)}`, { silent: true });
  }
  run(`git commit -m "chore: bump version to ${version} [skip ci]"`);

  // Create and push tag
  const branch = getCurrentBranch();
  const tagName = `v${version}`;
  ensureTag(tagName);
  run(`git push origin ${branch}`);
  run(`git push origin ${tagName}`);

  success('Version committed and pushed');
}

function publishGitHubRelease(tagName) {
  if (!tagName) {
    throw new Error('Missing release tag name for publish step');
  }
  run(`gh release edit ${tagName} --draft=false --repo ${RELEASE_REPO}`, { stdio: 'inherit' });
  success(`GitHub release created: https://github.com/${RELEASE_REPO}/releases/tag/${tagName}`);
}

function showHelp() {
  console.log(`
🚀 Desktop App Deployment

Usage: pnpm run deploy [version-type] [options]

Version Types:
  patch (default) - Increment patch version (0.1.0 → 0.1.1)
  minor           - Increment minor version (0.1.0 → 0.2.0)
  major           - Increment major version (0.1.0 → 1.0.0)

		Options:
		  --dry-run, -n   - Show what would happen without making changes
		  --build-only    - Build + package locally; skip GitHub release and git pushes
		  --sign          - With --build-only, force codesign + notarization (slower)
		  --no-sign       - Skip codesign + notarization (fast local build)
		  --force-unlock  - Remove stale deploy lock before starting
		  --security-scan - Scan existing local release artifacts for leaked credentials (no build/publish)
		  --no-bump       - Keep current package.json version (no version bump commit)
		  --no-pull       - Skip syncing with origin before deploying
		  --required      - Mark this release as a required update (blocks app until installed)
		  (Windows) Signing defaults to off. Set AGLIT_FORCE_WIN_SIGN=1 to enable.

	Examples:
	  pnpm run deploy                    # Patch version bump
	  pnpm run deploy minor              # Minor version bump
	  pnpm run deploy major              # Major version bump
	  pnpm run deploy --security-scan    # Validate local release artifacts only
	  pnpm run deploy --dry-run          # Test without changes
	  pnpm run deploy minor --dry-run    # Test minor bump
	  pnpm run deploy --required         # Required update release

This command will:
1. Run lint and type checks (ESLint + TypeScript for frontend and API)
2. Bump the version in package.json
3. Build and package installers for the current platform
4. Create a GitHub release in ${RELEASE_REPO}
5. Upload the installers as release assets
6. Commit and push the version bump

	Requirements:
	- GitHub CLI (gh) must be installed and authenticated (unless using --build-only)
	- Must be run from the desktop-app package directory
	`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    showHelp();
    return;
  }

  const securityScanOnly = args.includes('--security-scan');
  const isDryRun = args.includes('--dry-run') || args.includes('-n');
  const buildOnly = args.includes('--build-only') || args.includes('--local-only');
  let noSign = args.includes('--no-sign');
  const isRequired = args.includes('--required');
  const noBump = args.includes('--no-bump');
  const noPull = args.includes('--no-pull');
  const forceUnlock = args.includes('--force-unlock');
  const forceSignInBuildOnly =
    args.includes('--sign') || (process.env.AGLIT_BUILD_ONLY_SIGN || '').trim() === '1';

  // Build-only is a local validation mode. Default to skipping codesign/notarization
  // unless the caller explicitly opts in via --sign or AGLIT_BUILD_ONLY_SIGN=1.
  if (buildOnly && !forceSignInBuildOnly) {
    noSign = true;
  }

  // Scan-only mode: never builds, bumps, tags, publishes, or touches git state.
  // Intended to validate existing local artifacts in ./release.
  if (securityScanOnly) {
    if (!fs.existsSync(PACKAGE_JSON_PATH)) {
      error('Run this script from the desktop-app package directory');
      process.exit(1);
    }

    const version = getCurrentVersion();
    const releaseDir = getReleaseDir();
    log('Security scan mode enabled (--security-scan).');
    log(`Scanning local artifacts: releaseDir=${releaseDir} version=${version}`);
    assertNoBundledEnvFiles({ releaseDir, version });
    await assertNoPersonalIdentifiers({ releaseDir });
    success('Security scan passed.');
    return;
  }

  const forceWindowsSign = (process.env.AGLIT_FORCE_WIN_SIGN || '').trim() === '1';
  if (process.platform === 'win32' && !noSign && !forceWindowsSign) {
    noSign = true;
    log('Windows deploy defaults to no-sign. Set AGLIT_FORCE_WIN_SIGN=1 to enable signing.');
  }

  if (noSign) {
    process.env.SKIP_CODE_SIGNING = '1';
  }

  loadEnvFile();
  assertReleaseSmokeBypassesDisabled({ buildOnly, securityScanOnly });
  const versionType =
    args.filter(arg => !arg.startsWith('--') && !arg.startsWith('-'))[0] || 'patch';

  // Validate version type
  if (!['patch', 'minor', 'major'].includes(versionType)) {
    error(`Invalid version type: ${versionType}`);
    error('Valid types: patch, minor, major');
    process.exit(1);
  }

  log('Starting deployment...');
  log(`Version bump type: ${versionType}`);
  if (noBump) {
    log('Keeping current version (--no-bump)');
  }
  if (noSign) {
    log('Skipping signing & notarization (--no-sign)');
  }
  if (isRequired) {
    log('Marking release as REQUIRED update');
  }
  if (isDryRun) {
    log('🧪 DRY RUN MODE - No files will be modified or pushed');
  }
  if (buildOnly) {
    log('🏗️  BUILD-ONLY MODE - Will build/package locally; skipping GitHub release and git pushes');
  }

  // Check if we're in the right directory
  if (!fs.existsSync(PACKAGE_JSON_PATH)) {
    error('Run this script from the desktop-app package directory');
    process.exit(1);
  }

  if (!buildOnly) {
    // Check if gh CLI is available
    try {
      run('gh --version', { silent: true });
    } catch (err) {
      error('GitHub CLI (gh) is required. Install it from: https://cli.github.com/');
      process.exit(1);
    }
    try {
      run('gh auth status -h github.com', { silent: true });
    } catch (err) {
      error('GitHub CLI is not authenticated. Run: gh auth login');
      process.exit(1);
    }
  }

  try {
    registerDeployLockSignalHandlers();
    acquireDeployLock({ forceUnlock });

    const branch = getCurrentBranch();
    if (!noPull) {
      syncWithOrigin(branch);
    } else {
      log('Skipping git sync (--no-pull).');
    }

    if (isDryRun) {
      // Dry run - just show what would happen
      const currentVersion = getCurrentVersion();
      const newVersion = noBump ? currentVersion : bumpVersion(versionType);
      log('Would run pre-build checks:');
      log('  - ESLint on frontend (src/)');
      log('  - ESLint on API (api/src/)');
      log('  - TypeScript check on frontend');
      log('  - TypeScript check on electron/API');
      log(
        noBump
          ? `Would keep version at ${currentVersion}`
          : `Would bump version: ${currentVersion} → ${newVersion}`
      );
      log('Would build application');
      log(`Would package installers for current platform${noSign ? ' (signing skipped)' : ''}`);
      log(`Would create GitHub release: v${newVersion}`);
      log('Would commit and push changes');

      // Revert version change
      if (!noBump) {
        const packageJson = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
        packageJson.version = currentVersion;
        fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(packageJson, null, 2) + '\n');
      }

      success('Dry run completed - no changes made');
      return;
    }

    // 1. Run lint and type checks first (fail fast before packaging)
    // Ensure LFS-tracked Kokoro model files are actually present locally before we
    // proceed. If these are just pointer files, runtime assets won't be uploaded.
    ensureKokoroModelsAvailableViaGitLfs();
    await runChecks();

    // 2. Bump version
    const currentVersion = getCurrentVersion();
    const newVersion = noBump ? currentVersion : bumpVersion(versionType);
    const allowVersionReuse = (process.env.AGLIT_ALLOW_VERSION_REUSE || '').trim() === '1';
    if (!buildOnly && noBump && !allowVersionReuse) {
      const tagName = `v${newVersion}`;
      const releaseExists = tryRun(`gh release view ${tagName} --repo ${RELEASE_REPO}`, {
        silent: true,
      });
      if (releaseExists) {
        error(`Release ${tagName} already exists in ${RELEASE_REPO}.`);
        error(
          'Reusing a version can cause differential update checksum mismatches due to cached assets.'
        );
        error('Bump the version, or set AGLIT_ALLOW_VERSION_REUSE=1 to override.');
        process.exit(1);
      }
    }

    // 3. Package installers (this also builds the app via pnpm run package)
    await packageInstallers({ noSign, version: newVersion });

    if (buildOnly) {
      // Build-only mode still enforces packaged smoke checks, but skips release uploads/publish.
      await runPackagedSmokeTests({ version: newVersion });
      const releaseDir = getReleaseDir();
      success(`Build-only complete! Packaged version ${newVersion}.`);
      success(`Local artifacts: ${releaseDir}`);
      return;
    }

    const { notesPath } = generateReleaseNotes(newVersion, { required: isRequired });

    // 4. Run packaged smoke checks and release asset uploads concurrently.
    // Final publish is gated on both succeeding.
    log('Running packaged smoke tests and release asset uploads in parallel...');
    const smokePromise = runPackagedSmokeTests({ version: newVersion });
    const releaseUploadPromise = createGitHubRelease(newVersion, notesPath, { publish: false });

    const [smokeResult, releaseUploadResult] = await Promise.allSettled([
      smokePromise,
      releaseUploadPromise,
    ]);

    const parallelErrors = [];
    if (smokeResult.status === 'rejected') {
      parallelErrors.push(
        `packaged smoke tests failed: ${smokeResult.reason?.message || String(smokeResult.reason)}`
      );
    }
    if (releaseUploadResult.status === 'rejected') {
      parallelErrors.push(
        `release asset upload failed: ${
          releaseUploadResult.reason?.message || String(releaseUploadResult.reason)
        }`
      );
    }
    if (parallelErrors.length > 0) {
      throw new Error(parallelErrors.join(' | '));
    }

    publishGitHubRelease(releaseUploadResult.value.tagName);

    // 5. Commit and push
    if (noBump) {
      log('Committing version bump skipped (--no-bump). Tagging current commit only...');
      run(`git tag v${newVersion}`);
      run(`git push origin v${newVersion}`);
    } else {
      commitAndPush(newVersion);
    }

    success(`Deployment complete! Version ${newVersion} released.`);
    success(`View release: https://github.com/${RELEASE_REPO}/releases`);
  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
  } finally {
    releaseDeployLock();
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  main,
  runChecks,
  bumpVersion,
  buildApp,
  packageInstallers,
  createGitHubRelease,
  generateReleaseNotes,
};
