#!/usr/bin/env node

/**
 * Deployment script for desktop app
 * Builds installers and creates draft GitHub releases
 */

const { execSync, spawn } = require('child_process');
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
const SPARKLE_RESOURCES_DIR = path.join(__dirname, '..', 'resources', 'sparkle-cli');
const SPARKLE_GENERATE_APPCAST = path.join(SPARKLE_RESOURCES_DIR, 'bin', 'generate_appcast');
const SPARKLE_GENERATE_KEYS = path.join(SPARKLE_RESOURCES_DIR, 'bin', 'generate_keys');
const SPARKLE_ZIP_SUFFIX = process.env.AGLIT_SPARKLE_ZIP_SUFFIX || '-sparkle.zip';
const SPARKLE_DELTA_COMPRESSION = (process.env.AGLIT_SPARKLE_DELTA_COMPRESSION || '').trim();
// Sparkle delta generation can be extremely slow for our large .app payloads (big app.asar).
// Default to *no deltas* unless explicitly enabled via env var.
// Sparkle works fine without deltas; it will download the full sparkle zip.
const DEFAULT_SPARKLE_MAX_DELTAS = process.platform === 'darwin' ? '0' : '1';
const SPARKLE_ZIP_PREFIX = process.env.AGLIT_SPARKLE_ZIP_PREFIX || 'Aglit.AI';
const GITHUB_RELEASE_ASSET_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const SPARKLE_APPCAST_CACHE_DIR =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Caches', 'Sparkle_generate_appcast')
    : null;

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

function shouldCleanSparkleCache() {
  if (process.platform !== 'darwin') {
    return false;
  }
  if ((process.env.AGLIT_KEEP_SPARKLE_CACHE || '').trim() === '1') {
    return false;
  }
  const explicit = (process.env.AGLIT_CLEAN_SPARKLE_CACHE || '').trim();
  if (!explicit) {
    // Default to cleaning on macOS; Sparkle's cache can grow extremely large.
    return true;
  }
  return explicit === '1' || explicit.toLowerCase() === 'true';
}

function cleanupSparkleCache({ reason = '' } = {}) {
  if (!shouldCleanSparkleCache()) {
    return;
  }
  if (!SPARKLE_APPCAST_CACHE_DIR) {
    return;
  }
  try {
    if (!fs.existsSync(SPARKLE_APPCAST_CACHE_DIR)) {
      return;
    }
    log(
      `🧹 Cleaning Sparkle generate_appcast cache${
        reason ? ` (${reason})` : ''
      }: ${SPARKLE_APPCAST_CACHE_DIR}`
    );
    fs.rmSync(SPARKLE_APPCAST_CACHE_DIR, { recursive: true, force: true });
    log('✅ Sparkle cache cleaned');
  } catch (error) {
    log(
      `⚠️  Failed to clean Sparkle cache at ${SPARKLE_APPCAST_CACHE_DIR}: ${
        error?.message || String(error)
      }`
    );
  }
}

function clearXattrsRecursive(targetPath, { fatal = false } = {}) {
  // macOS xattr doesn't support recursive flags consistently across environments.
  // Always do a recursive clear via find/xargs to avoid noisy failures.
  const command = `find ${quote(targetPath)} -print0 | xargs -0 xattr -c`;
  if (fatal) run(command);
  else tryRun(command, { silent: true });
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
      error(`Command failed to start: ${command}`);
      error(err.message);
      reject(err);
    });

    child.on('close', code => {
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

function ensureSparkleTools() {
  if (process.platform !== 'darwin' || process.env.AGLIT_DISABLE_SPARKLE === '1') {
    return;
  }

  const sparkleScript = path.join(__dirname, 'ensure-sparkle-cli.js');
  run(`node "${sparkleScript}"`, { stdio: 'inherit' });

  if (!fs.existsSync(SPARKLE_GENERATE_APPCAST)) {
    error(`Sparkle generate_appcast not found at ${SPARKLE_GENERATE_APPCAST}`);
    process.exit(1);
  }
}

function maybeFetchPreviousSparkleZip({ previousVersion, releaseDir }) {
  if (!previousVersion) {
    return false;
  }
  if (process.platform !== 'darwin' || process.env.AGLIT_DISABLE_SPARKLE === '1') {
    return false;
  }
  const maxDeltasRaw = (process.env.AGLIT_SPARKLE_MAX_DELTAS || DEFAULT_SPARKLE_MAX_DELTAS).trim();
  const maxDeltas = Number.parseInt(maxDeltasRaw, 10);
  if (Number.isFinite(maxDeltas) && maxDeltas <= 0) {
    log(`Skipping previous Sparkle asset download (maximum deltas=${maxDeltasRaw}).`);
    return false;
  }
  if (process.env.AGLIT_SPARKLE_FETCH_PREVIOUS === '0') {
    log('Skipping previous Sparkle asset download (AGLIT_SPARKLE_FETCH_PREVIOUS=0).');
    return false;
  }

  const pattern =
    process.env.AGLIT_SPARKLE_PREVIOUS_ASSET_PATTERN ||
    `${SPARKLE_ZIP_PREFIX}-${previousVersion}-mac-*${SPARKLE_ZIP_SUFFIX}`;
  const tag = process.env.AGLIT_SPARKLE_PREVIOUS_TAG || `v${previousVersion}`;
  const cleanupNonSparkleZips = () => {
    const extraZips = fs
      .readdirSync(releaseDir)
      .filter(
        file =>
          file.includes(previousVersion) &&
          file.toLowerCase().endsWith('.zip') &&
          !file.endsWith(SPARKLE_ZIP_SUFFIX)
      );
    for (const file of extraZips) {
      try {
        fs.rmSync(path.join(releaseDir, file), { force: true });
      } catch {}
    }
  };

  log(`Fetching previous Sparkle asset (${pattern}) from ${RELEASE_REPO} ${tag}...`);
  tryRun(
    `gh release download ${tag} --repo ${RELEASE_REPO} --dir "${releaseDir}" --pattern "${pattern}" --skip-existing`,
    { stdio: 'inherit' }
  );

  const listSparkleFiles = () =>
    fs
      .readdirSync(releaseDir)
      .filter(file => file.includes(previousVersion) && file.endsWith(SPARKLE_ZIP_SUFFIX));
  const splitSparkleFilesByValidity = files => {
    const valid = [];
    const invalid = [];
    for (const file of files) {
      const fullPath = path.join(releaseDir, file);
      if (verifySparkleZipExtractable(fullPath)) {
        valid.push(file);
      } else {
        invalid.push(file);
      }
    }
    return { valid, invalid };
  };

  let sparkleFiles = listSparkleFiles();
  if (sparkleFiles.length > 0) {
    let { valid, invalid } = splitSparkleFilesByValidity(sparkleFiles);
    if (invalid.length > 0) {
      for (const file of invalid) {
        try {
          fs.rmSync(path.join(releaseDir, file), { force: true });
        } catch {}
      }
      log(`⚠️ Previous Sparkle zips failed extraction. Re-downloading with --clobber...`);
      tryRun(
        `gh release download ${tag} --repo ${RELEASE_REPO} --dir "${releaseDir}" --pattern "${pattern}" --clobber`,
        { stdio: 'inherit' }
      );
      sparkleFiles = listSparkleFiles();
      ({ valid, invalid } = splitSparkleFilesByValidity(sparkleFiles));
    }

    if (invalid.length > 0) {
      log(`⚠️ Attempting to repair ${invalid.length} invalid Sparkle zip(s)...`);
      for (const file of invalid) {
        repairSparkleZip(path.join(releaseDir, file));
      }
      sparkleFiles = listSparkleFiles();
      ({ valid, invalid } = splitSparkleFilesByValidity(sparkleFiles));
    }

    for (const file of invalid) {
      try {
        fs.rmSync(path.join(releaseDir, file), { force: true });
      } catch {}
    }

    if (valid.length > 0) {
      cleanupNonSparkleZips();
      return true;
    }

    log(
      `⚠️ Previous Sparkle assets for ${previousVersion} are invalid after retry/repair. ` +
        'Falling back to standard zip conversion.'
    );
  }

  const fallbackPattern =
    process.env.AGLIT_SPARKLE_PREVIOUS_FALLBACK_PATTERN ||
    `${SPARKLE_ZIP_PREFIX}-${previousVersion}-mac-*.zip`;
  log(`⚠️ No Sparkle zips found for ${previousVersion}. Falling back to ${fallbackPattern}...`);
  const fallbackOk = tryRun(
    `gh release download ${tag} --repo ${RELEASE_REPO} --dir "${releaseDir}" --pattern "${fallbackPattern}" --skip-existing`,
    { stdio: 'inherit' }
  );

  if (!fallbackOk) {
    log(
      `⚠️ Unable to download previous assets for ${previousVersion}. ` +
        'Deltas will not be generated.'
    );
    return false;
  }

  const fallbackZips = fs
    .readdirSync(releaseDir)
    .filter(
      file =>
        file.includes(previousVersion) &&
        file.toLowerCase().endsWith('.zip') &&
        !file.endsWith(SPARKLE_ZIP_SUFFIX)
    );

  if (fallbackZips.length === 0) {
    return false;
  }

  let converted = 0;
  for (const zipName of fallbackZips) {
    const zipPath = path.join(releaseDir, zipName);
    if (convertElectronBuilderZipToSparkleZip(zipPath, { version: previousVersion, releaseDir })) {
      const sparkleZipPath = zipPath.replace(/\.zip$/i, SPARKLE_ZIP_SUFFIX);
      repairSparkleZip(sparkleZipPath);
      converted += 1;
    }
  }

  if (converted > 0) {
    cleanupNonSparkleZips();
  }

  return converted > 0;
}

function verifySparkleZipExtractable(zipPath) {
  if (!fs.existsSync(zipPath)) {
    return false;
  }
  if (tryRun(`unzip -t ${quote(zipPath)}`, { silent: true })) {
    return true;
  }
  return false;
}

function repairSparkleZip(zipPath) {
  if (!fs.existsSync(zipPath)) {
    return false;
  }
  if (verifySparkleZipExtractable(zipPath)) {
    return true;
  }

  log(`⚠️ Repairing Sparkle zip (ditto failed): ${path.basename(zipPath)}`);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sparkle-repair-'));
  let extracted = tryRun(`unzip -q ${quote(zipPath)} -d ${quote(tempDir)}`);
  if (!extracted) {
    extracted = tryRun(`ditto -xk ${quote(zipPath)} ${quote(tempDir)}`);
  }
  if (!extracted) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    return false;
  }

  const appCandidates = fs
    .readdirSync(tempDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.app'))
    .map(entry => entry.name);
  const appPath = appCandidates.length > 0 ? path.join(tempDir, appCandidates[0]) : null;
  if (!appPath) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    return false;
  }

  clearXattrsRecursive(appPath);
  tryRun(`find ${quote(tempDir)} -name "__MACOSX" -prune -exec rm -rf {} +`);

  const zipOk = tryRun(
    `ditto -c -k ${SPARKLE_DITTO_ZIP_FLAGS} ${quote(appPath)} ${quote(zipPath)}`
  );

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}

  if (!zipOk) {
    return false;
  }
  return verifySparkleZipExtractable(zipPath);
}

function convertElectronBuilderZipToSparkleZip(zipPath, { version, releaseDir }) {
  const zipName = path.basename(zipPath);
  const match = zipName.match(/-mac-([^.]+)\.zip$/i);
  const arch = match?.[1] || 'universal';
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sparkle-prev-'));

  log(`Extracting previous zip ${zipName} for Sparkle delta generation...`);
  let extractOk = tryRun(
    `ditto -xk ${SPARKLE_DITTO_COPY_FLAGS} ${quote(zipPath)} ${quote(tempDir)}`
  );
  if (!extractOk) {
    extractOk = tryRun(`ditto -xk ${quote(zipPath)} ${quote(tempDir)}`);
  }
  if (!extractOk) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    return false;
  }

  let appPath = null;
  const candidates = fs.readdirSync(tempDir);
  for (const entry of candidates) {
    if (entry.endsWith('.app')) {
      appPath = path.join(tempDir, entry);
      break;
    }
  }

  if (!appPath) {
    log(`⚠️ No .app found in ${zipName}; skipping Sparkle conversion.`);
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    return false;
  }

  log(`Sanitizing extended attributes for previous app (${zipName})...`);
  clearXattrsRecursive(appPath);

  const sparkleZipName = `${SPARKLE_ZIP_PREFIX}-${version}-mac-${arch}${SPARKLE_ZIP_SUFFIX}`;
  const sparkleZipPath = path.join(releaseDir, sparkleZipName);

  log(`Creating fallback Sparkle zip: ${sparkleZipName}`);
  const zipOk = tryRun(
    `ditto -c -k ${SPARKLE_DITTO_ZIP_FLAGS} ${quote(appPath)} ${quote(sparkleZipPath)}`
  );

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}

  if (zipOk) {
    try {
      fs.rmSync(zipPath, { force: true });
    } catch {}
  }

  return zipOk;
}
function findMacAppBundles(releaseDir) {
  const bundles = [];
  const entries = fs.readdirSync(releaseDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('mac-')) {
      continue;
    }

    const macDir = path.join(releaseDir, entry.name);
    const appCandidates = fs
      .readdirSync(macDir, { withFileTypes: true })
      .filter(child => child.isDirectory() && child.name.endsWith('.app'))
      .map(child => child.name);

    if (appCandidates.length === 0) {
      continue;
    }

    const appName = appCandidates[0];
    const arch = entry.name.replace(/^mac-/, '') || 'universal';
    bundles.push({ appName, appPath: path.join(macDir, appName), arch });
  }

  return bundles;
}

const SPARKLE_DITTO_COPY_FLAGS = '--noextattr --noqtn';
const SPARKLE_DITTO_ZIP_FLAGS = '--noextattr --noqtn --sequesterRsrc --keepParent';

function createSparkleZips(version, { releaseDir, sparkleDir }) {
  if (process.platform !== 'darwin') {
    return [];
  }

  const bundles = findMacAppBundles(releaseDir);
  if (bundles.length === 0) {
    error('No macOS app bundles found for Sparkle packaging.');
    process.exit(1);
  }

  const readPlistValue = (plistPath, key) => {
    try {
      const out = execSync(`/usr/libexec/PlistBuddy -c "Print :${key}" "${plistPath}"`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return String(out || '').trim();
    } catch {
      return '';
    }
  };

  const sparkleZipPaths = [];

  for (const bundle of bundles) {
    // Fail fast if the packaged app bundle doesn't match the version we're about to publish.
    // If we proceed, Sparkle appcast generation can fail with "duplicate updates" (same bundle
    // version across different archive filenames) or ship incorrect version metadata.
    const infoPlistPath = path.join(bundle.appPath, 'Contents', 'Info.plist');
    if (fs.existsSync(infoPlistPath)) {
      const bundleShortVersion = readPlistValue(infoPlistPath, 'CFBundleShortVersionString');
      const bundleVersion = readPlistValue(infoPlistPath, 'CFBundleVersion');
      if (bundleShortVersion && bundleShortVersion !== version) {
        error(
          `Packaged app CFBundleShortVersionString (${bundleShortVersion}) does not match deploy version (${version}).`
        );
        error(`App bundle: ${bundle.appPath}`);
        process.exit(1);
      }
      if (bundleVersion && bundleVersion !== version) {
        error(
          `Packaged app CFBundleVersion (${bundleVersion}) does not match deploy version (${version}).`
        );
        error(`App bundle: ${bundle.appPath}`);
        process.exit(1);
      }
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-sparkle-'));
    const stagingAppPath = path.join(tempDir, bundle.appName);

    // Copy without extended attributes to avoid Sparkle delta failures.
    if (
      !tryRun(`ditto ${SPARKLE_DITTO_COPY_FLAGS} ${quote(bundle.appPath)} ${quote(stagingAppPath)}`)
    ) {
      // Fallback if ditto doesn't recognize the flags.
      run(`ditto ${quote(bundle.appPath)} ${quote(stagingAppPath)}`);
    }

    log(`Sanitizing extended attributes for ${bundle.appName} (${bundle.arch})...`);
    clearXattrsRecursive(stagingAppPath, { fatal: false });

    const sparkleZipName = `${SPARKLE_ZIP_PREFIX}-${version}-mac-${bundle.arch}${SPARKLE_ZIP_SUFFIX}`;
    const sparkleZipPath = path.join(sparkleDir, sparkleZipName);

    log(`Creating Sparkle zip: ${sparkleZipName}`);
    run(`ditto -c -k ${SPARKLE_DITTO_ZIP_FLAGS} ${quote(stagingAppPath)} ${quote(sparkleZipPath)}`);

    sparkleZipPaths.push(sparkleZipPath);

    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }

  return sparkleZipPaths;
}

function copySparkleArtifacts({ sparkleDir, releaseDir, version }) {
  const files = fs.readdirSync(sparkleDir);
  for (const file of files) {
    const lower = file.toLowerCase();
    if (
      lower.endsWith('appcast.xml') ||
      lower.endsWith('.delta') ||
      lower.endsWith('.delta.zip') ||
      (lower.endsWith('.zip') && file.includes(`-${version}-`))
    ) {
      fs.copyFileSync(path.join(sparkleDir, file), path.join(releaseDir, file));
    }
  }
}

function hasSparkleArtifacts(version, { previousVersion, releaseDir }) {
  if (!fs.existsSync(releaseDir)) {
    return false;
  }

  const files = fs.readdirSync(releaseDir);
  const hasAppcast = files.some(file => file.toLowerCase().endsWith('appcast.xml'));
  const hasSparkleZip = files.some(
    file => file.includes(`-${version}-`) && file.endsWith(SPARKLE_ZIP_SUFFIX)
  );
  const hasDelta = files.some(file => {
    const lower = file.toLowerCase();
    return (
      file.includes(`${version}-`) && (lower.endsWith('.delta') || lower.endsWith('.delta.zip'))
    );
  });
  const maxDeltasRaw = (process.env.AGLIT_SPARKLE_MAX_DELTAS || DEFAULT_SPARKLE_MAX_DELTAS).trim();
  const maxDeltas = Number.parseInt(maxDeltasRaw, 10);
  const needsDelta = Boolean(
    Number.isFinite(maxDeltas) && maxDeltas > 0 && previousVersion && previousVersion !== version
  );

  return hasAppcast && hasSparkleZip && (!needsDelta || hasDelta);
}

function generateSparkleAppcast(version, { previousVersion } = {}) {
  if (process.platform !== 'darwin' || process.env.AGLIT_DISABLE_SPARKLE === '1') {
    return;
  }

  ensureSparkleTools();

  const releaseDir = getReleaseDir();
  if (!fs.existsSync(releaseDir)) {
    error('Release directory missing for Sparkle appcast generation.');
    process.exit(1);
  }

  if (hasSparkleArtifacts(version, { previousVersion, releaseDir })) {
    log('Sparkle artifacts already exist; skipping regeneration.');
    return;
  }

  const sparkleDir = path.join(releaseDir, 'sparkle');
  fs.rmSync(sparkleDir, { recursive: true, force: true });
  fs.mkdirSync(sparkleDir, { recursive: true });

  // Only fetch previous Sparkle zips when delta generation is enabled.
  // When deltas are disabled (max deltas=0), fetching previous assets just increases deploy time
  // and can create confusing "duplicate update" failures if a stale app bundle is present.
  maybeFetchPreviousSparkleZip({ previousVersion, releaseDir: sparkleDir });

  const sparkleZips = createSparkleZips(version, { releaseDir, sparkleDir });
  if (sparkleZips.length === 0) {
    error('No Sparkle zips generated for appcast.');
    process.exit(1);
  }

  const rawDownloadUrlPrefix =
    process.env.AGLIT_SPARKLE_DOWNLOAD_URL_PREFIX ||
    `https://github.com/${RELEASE_REPO}/releases/download/v${version}`;
  const downloadUrlPrefix = rawDownloadUrlPrefix.replace(/\/?$/, '/');

  const keyFileOverride = process.env.AGLIT_SPARKLE_KEY_FILE || process.env.SPARKLE_KEY_FILE || '';
  const privateKey = process.env.AGLIT_SPARKLE_PRIVATE_KEY || process.env.SPARKLE_PRIVATE_KEY || '';
  const signingModeOverride = (process.env.AGLIT_SPARKLE_SIGNING_MODE || '').trim().toLowerCase();

  const resolvePackagedMacAppBundle = () => {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    return path.join(getReleaseDir(), `mac-${arch}`, 'Aglit AI.app');
  };

  const readSparklePublicKeyFromApp = appBundlePath => {
    try {
      const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
      if (!fs.existsSync(plistPath)) return '';
      const value = execSync(`/usr/libexec/PlistBuddy -c "Print :SUPublicEDKey" "${plistPath}"`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return value;
    } catch {
      return '';
    }
  };

  const readSparklePublicKeyFromKeychain = () => {
    try {
      const out = execSync(`"${SPARKLE_GENERATE_KEYS}" -p`, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      // generate_keys prints the public key on the last line.
      const lines = out
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);
      return lines[lines.length - 1] || '';
    } catch {
      return '';
    }
  };

  const deriveSparklePublicKeyFromPrivateKeyText = keyText => {
    // Sparkle's exported private key (generate_keys -x) is base64 encoding of the 32-byte seed.
    // Some setups may provide a 64-byte secret key; support both.
    const nacl = require('tweetnacl');
    const trimmed = String(keyText || '').trim();
    if (!trimmed) return '';
    const bytes = Buffer.from(trimmed, 'base64');
    if (bytes.length !== 32 && bytes.length !== 64) {
      throw new Error(
        `Unexpected Sparkle private key length (${bytes.length} bytes after base64 decode)`
      );
    }
    const kp =
      bytes.length === 32
        ? nacl.sign.keyPair.fromSeed(new Uint8Array(bytes))
        : nacl.sign.keyPair.fromSecretKey(new Uint8Array(bytes));
    return Buffer.from(kp.publicKey).toString('base64');
  };

  const packagedAppPath = resolvePackagedMacAppBundle();
  const appPublicKey = readSparklePublicKeyFromApp(packagedAppPath);
  const keychainPublicKey = readSparklePublicKeyFromKeychain();

  const appMatchesKeychainKey = Boolean(
    appPublicKey && keychainPublicKey && appPublicKey === keychainPublicKey
  );

  const resolveFileSigningCandidate = () => {
    let keyPath = (keyFileOverride || '').trim();
    let tempKeyPath = null;
    if (!keyPath) {
      const pk = String(privateKey || '').trim();
      if (!pk) {
        return { keyPath: null, tempKeyPath: null, derivedPublicKey: '' };
      }
      tempKeyPath = path.join(os.tmpdir(), `sparkle-key-${Date.now()}.txt`);
      fs.writeFileSync(tempKeyPath, pk, { mode: 0o600 });
      keyPath = tempKeyPath;
    }

    const keyText = fs.readFileSync(keyPath, 'utf8');
    const derivedPublicKey = deriveSparklePublicKeyFromPrivateKeyText(keyText);
    return { keyPath, tempKeyPath, derivedPublicKey };
  };

  const exportKeychainPrivateKeyToTempFile = () => {
    const tmp = path.join(os.tmpdir(), `sparkle-keychain-export-${Date.now()}.txt`);
    execSync(`"${SPARKLE_GENERATE_KEYS}" -x "${tmp}"`, {
      encoding: 'utf8',
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return tmp;
  };

  const fileCandidate = resolveFileSigningCandidate();
  const fileKeyMatchesApp = Boolean(
    appPublicKey &&
    fileCandidate.keyPath &&
    fileCandidate.derivedPublicKey &&
    appPublicKey === fileCandidate.derivedPublicKey
  );

  let signingMode = 'file';
  let keyPath = '';
  let tempKeyPath = null;

  if (signingModeOverride === 'file') {
    signingMode = 'file';
  } else if (signingModeOverride === 'keychain') {
    signingMode = 'keychain';
  } else if (fileKeyMatchesApp) {
    signingMode = 'file';
  } else if (appMatchesKeychainKey) {
    signingMode = 'keychain';
  } else {
    signingMode = 'file';
  }

  log(
    `Sparkle signing mode: ${signingMode} (override=${signingModeOverride || 'none'}, ` +
      `appKey=${appPublicKey ? 'yes' : 'no'}, fileKeyMatchesApp=${fileKeyMatchesApp}, keychainKeyMatchesApp=${appMatchesKeychainKey})`
  );

  if (signingMode === 'file') {
    if (!fileCandidate.keyPath) {
      if (appMatchesKeychainKey) {
        signingMode = 'keychain';
      } else {
        error(
          'Missing Sparkle signing key. Set AGLIT_SPARKLE_PRIVATE_KEY/AGLIT_SPARKLE_KEY_FILE, or ensure the Sparkle key exists in your Keychain.'
        );
        process.exit(1);
      }
    } else if (appPublicKey && fileCandidate.derivedPublicKey && !fileKeyMatchesApp) {
      // Do not sign with a mismatched file key. Prefer keychain if that matches.
      if (appMatchesKeychainKey) {
        warn(
          `⚠️  Sparkle file key does not match packaged SUPublicEDKey; using Keychain key instead.\n` +
            `    appKey=${appPublicKey}\n` +
            `    fileKey=${fileCandidate.derivedPublicKey}\n` +
            `    keychainKey=${keychainPublicKey}`
        );
        signingMode = 'keychain';
      } else {
        error('Sparkle signing key mismatch detected.');
        error(
          `Packaged app SUPublicEDKey (${appPublicKey}) does not match derived public key (${fileCandidate.derivedPublicKey}).`
        );
        error(
          'Fix: use a Sparkle signing private key that matches the app key, or update the app SUPublicEDKey (breaking existing installs).'
        );
        process.exit(1);
      }
    } else {
      keyPath = fileCandidate.keyPath;
      tempKeyPath = fileCandidate.tempKeyPath;
    }
  }

  if (signingMode === 'keychain') {
    // Validate the packaged app key matches the keychain public key (when available).
    if (appPublicKey && keychainPublicKey && appPublicKey !== keychainPublicKey) {
      error('Sparkle keychain signing mismatch detected.');
      error(
        `Packaged app SUPublicEDKey (${appPublicKey}) does not match keychain public key (${keychainPublicKey}).`
      );
      error('Fix: update the app SUPublicEDKey, or sign using a matching private key file.');
      process.exit(1);
    }

    // Avoid Keychain access prompts by exporting the keychain key to a temp file and using file signing.
    try {
      const exportedKeyPath = exportKeychainPrivateKeyToTempFile();
      const exportedText = fs.readFileSync(exportedKeyPath, 'utf8');
      const exportedPublicKey = deriveSparklePublicKeyFromPrivateKeyText(exportedText);
      if (appPublicKey && exportedPublicKey && appPublicKey !== exportedPublicKey) {
        throw new Error('exported key does not match packaged SUPublicEDKey');
      }
      signingMode = 'file';
      keyPath = exportedKeyPath;
      tempKeyPath = exportedKeyPath;
      log('Sparkle keychain export successful; using file signing to avoid Keychain prompts.');
    } catch (err) {
      warn(
        `⚠️  Failed to export Sparkle keychain key for non-interactive signing; using Keychain signing. (${err.message || err})`
      );
    }
  }

  const args = [`"${SPARKLE_GENERATE_APPCAST}"`];
  if (signingMode === 'file') {
    args.push(`--ed-key-file "${keyPath}"`);
  }
  args.push(
    `--download-url-prefix "${downloadUrlPrefix}"`,
    `--maximum-deltas "${process.env.AGLIT_SPARKLE_MAX_DELTAS || DEFAULT_SPARKLE_MAX_DELTAS}"`,
    `"${sparkleDir}"`
  );
  if (SPARKLE_DELTA_COMPRESSION) {
    args.splice(args.length - 1, 0, `--delta-compression "${SPARKLE_DELTA_COMPRESSION}"`);
  }

  log('Generating Sparkle appcast + delta updates...');
  run(args.join(' '), { stdio: 'inherit' });

  // generate_appcast needs previous Sparkle zips present to compute delta metadata; that also causes it
  // to emit additional <item> entries with URLs that incorrectly share the latest download prefix.
  // Our release strategy is "each version has its own GitHub release asset folder", so older items
  // would 404. Keep only the latest item in appcast.xml while preserving delta metadata inside it.
  try {
    const appcastPath = path.join(sparkleDir, 'appcast.xml');
    if (fs.existsSync(appcastPath)) {
      const xml = fs.readFileSync(appcastPath, 'utf8');
      const firstItemStart = xml.indexOf('<item>');
      const firstItemEnd = firstItemStart === -1 ? -1 : xml.indexOf('</item>', firstItemStart);
      const channelCloseIdx = xml.lastIndexOf('</channel>');
      if (firstItemStart !== -1 && firstItemEnd !== -1 && channelCloseIdx !== -1) {
        const head = xml.slice(0, firstItemStart);
        const firstItem = xml.slice(firstItemStart, firstItemEnd + '</item>'.length);
        const tail = xml.slice(channelCloseIdx);
        fs.writeFileSync(appcastPath, head + firstItem + '\n' + tail, 'utf8');
      } else {
        warn(
          `⚠️  Sparkle appcast.xml did not match expected structure; leaving as-is: ${appcastPath}`
        );
      }
    }
  } catch (err) {
    warn(`⚠️  Failed to normalize Sparkle appcast.xml: ${err.message || err}`);
  }

  copySparkleArtifacts({ sparkleDir, releaseDir, version });
  cleanupSparkleCache({ reason: 'after generate_appcast' });

  if (tempKeyPath) {
    try {
      fs.rmSync(tempKeyPath, { force: true });
    } catch {}
  }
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
  'AGLIT_SPARKLE_PRIVATE_KEY',
  'SPARKLE_PRIVATE_KEY',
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

async function packageInstallers({ noSign = false, version = '', previousVersion = '' } = {}) {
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
    // Best-effort: stop any running app instances that could lock the release dir.
    try {
      execSync('taskkill /F /IM "Aglit AI.exe" /T', { stdio: 'ignore' });
    } catch {}
    try {
      execSync('taskkill /F /IM "Aglit AI (Dev).exe" /T', { stdio: 'ignore' });
    } catch {}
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
  if (platform === 'darwin' && version) {
    env.AGLIT_PARALLEL_SPARKLE = '1';
    env.AGLIT_DEPLOY_VERSION = version;
    if (previousVersion) {
      env.AGLIT_SPARKLE_PREVIOUS_VERSION = previousVersion;
    }
  }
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

async function createGitHubRelease(version, notesFilePath) {
  log('Creating GitHub release...');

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
          file.endsWith(SPARKLE_ZIP_SUFFIX) ||
          lower.endsWith('.delta') ||
          lower.endsWith('.delta.zip') ||
          lower.endsWith('appcast.xml')
        );
      }
      return (
        lower.endsWith('.dmg') ||
        lower.endsWith('.zip') ||
        lower.endsWith('.zip.blockmap') ||
        lower.endsWith('.exe.blockmap') ||
        lower.endsWith('.delta') ||
        lower.endsWith('.delta.zip') ||
        lower.endsWith('appcast.xml') ||
        lower.endsWith('.exe') ||
        lower.endsWith('.appimage') ||
        lower.endsWith('.yml')
      );
    });

    const uploadConcurrency = parseUploadConcurrency();
    const installerPaths = installerFiles.map(file => path.join(releaseDir, file));
    const appcastPaths = installerPaths.filter(filePath =>
      filePath.toLowerCase().endsWith('appcast.xml')
    );
    const nonAppcastPaths = installerPaths.filter(
      filePath => !filePath.toLowerCase().endsWith('appcast.xml')
    );

    await uploadAssetsInParallel(tagName, nonAppcastPaths, {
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

    // Always upload appcast last so clients never fetch a feed before assets exist.
    await uploadAssetsInParallel(tagName, appcastPaths, { concurrency: 1, label: 'appcast' });
  }

  // GitHub draft releases use an "untagged-..." download URL prefix, which breaks:
  // 1) Sparkle appcast enclosure URLs (we publish /download/vX/)
  // 2) runtime asset downloads that are version-addressed.
  // So: always publish the release once assets/appcast are uploaded.
  run(`gh release edit ${tagName} --draft=false --repo ${RELEASE_REPO}`, { stdio: 'inherit' });

  success(`GitHub release created: https://github.com/${RELEASE_REPO}/releases/tag/${tagName}`);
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
    // Avoid parallel Sparkle generation (afterSign hook) during local validation runs.
    process.env.AGLIT_DISABLE_SPARKLE = '1';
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
    const previousVersion = noBump
      ? process.env.AGLIT_SPARKLE_PREVIOUS_VERSION || currentVersion
      : currentVersion;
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
    await packageInstallers({ noSign, version: newVersion, previousVersion });

    // 3c. Post-package production smoke tests (must pass before creating a GitHub release).
    await runPackagedSmokeTests({ version: newVersion });

    // 3b. Generate Sparkle appcast + deltas (macOS only)
    // Build-only runs are intended for local packaging validation and should not
    // fail due to Sparkle appcast/delta generation (which can be disk/network heavy).
    if (!buildOnly) {
      generateSparkleAppcast(newVersion, { previousVersion });
    } else {
      log('Skipping Sparkle appcast/delta generation (--build-only).');
      cleanupSparkleCache({ reason: 'after build-only packaging' });
    }

    const { notesPath } = generateReleaseNotes(newVersion, { required: isRequired });

    if (buildOnly) {
      const releaseDir = getReleaseDir();
      success(`Build-only complete! Packaged version ${newVersion}.`);
      success(`Local artifacts: ${releaseDir}`);
      return;
    }

    // 4. Create GitHub release
    await createGitHubRelease(newVersion, notesPath);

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
    cleanupSparkleCache({ reason: 'after deploy' });
  } catch (err) {
    error(`Deployment failed: ${err.message}`);
    process.exit(1);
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
  generateSparkleAppcast,
  cleanupSparkleCache,
  ensureSparkleTools,
};
