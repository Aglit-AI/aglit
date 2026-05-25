#!/usr/bin/env node
/**
 * Extract bundled Python virtual environments at app startup.
 *
 * This script:
 * 1. Checks if bundled venvs exist in resources/python-venvs/
 * 2. Extracts any that aren't already in the app's python-venvs/<platform>/ directory
 * 3. Validates extraction by checking for the Python binary
 *
 * Called from the app startup sequence before any Python-dependent features.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { fileURLToPath, pathToFileURL } = require('url');
const { spawn, spawnSync } = require('child_process');

const MAX_REDIRECTS = 5;
const EXTRACT_VISION_VENV_ON_STARTUP = process.env.AGLIT_EXTRACT_VISION_VENV_ON_STARTUP === '1';
const DEFAULT_RUNTIME_ASSET_TAG = 'models';
const DISABLED_STARTUP_VENV_NAMES = new Set(['whisper', 'kokoro-tts', 'home-assistant']);
const DISABLED_STARTUP_VENV_ARCHIVES = new Set([
  'whisper.tar.gz',
  'stt.tar.gz',
  'kokoro-tts.tar.gz',
  'tts.tar.gz',
  'home-assistant.tar.gz',
]);
let cachedAppPackageMetadata = null;

/**
 * Get the app installation path (where bundled resources live)
 */
function getAppInstallationPath() {
  const override = (process.env.AGLIT_AI_PATH || '').trim();
  if (override) {
    const resolved = override.startsWith('~/')
      ? path.join(os.homedir(), override.slice(2))
      : override;
    const absolute = path.resolve(resolved);
    if (fs.existsSync(absolute)) {
      return absolute;
    }
  }

  // In packaged app: process.resourcesPath points to Resources folder.
  // In dev, Electron still has process.resourcesPath (dev-electron-dist cache),
  // so we must explicitly detect dev runtime and avoid treating that as packaged.
  const packagedRuntime =
    process.resourcesPath &&
    !process.resourcesPath.includes('node_modules') &&
    !process.resourcesPath.includes('dev-electron-dist') &&
    (fs.existsSync(path.join(process.resourcesPath, 'app.asar')) ||
      fs.existsSync(path.join(process.resourcesPath, 'app.asar.unpacked')));

  if (packagedRuntime) {
    return process.resourcesPath;
  }

  // In development, resolve the desktop-app package root by locating bundled venv
  // manifests (resources/python-venvs/<platform>/manifest.json).
  const devCandidates = [
    process.cwd(),
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
    path.resolve(__dirname, '..', '..', '..', '..'),
    path.resolve(__dirname, '..', '..', '..', '..', '..'),
    path.resolve(__dirname, '..', '..', '..', '..', '..', '..'),
  ];

  for (const candidate of devCandidates) {
    const manifest = path.join(
      candidate,
      'resources',
      'python-venvs',
      process.platform,
      'manifest.json'
    );
    if (fs.existsSync(manifest)) {
      return candidate;
    }
  }

  // Final fallback for local execution from desktop-app package
  return path.resolve(__dirname, '..', '..');
}

/**
 * Get the user data path (where extracted venvs should live)
 * This is writable and persists across app updates.
 */
function getUserDataPath() {
  const os = require('os');
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/') ? path.join(os.homedir(), override.slice(2)) : override;
  }
  // Determine if we're in dev mode
  const isDevMode =
    process.env.NODE_ENV === 'development' ||
    (process.resourcesPath && process.resourcesPath.includes('node_modules'));
  const appName = isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

function getRuntimeChannel() {
  const explicit = normalizeOptionalString(process.env.AGLIT_RUNTIME_CHANNEL);
  if (explicit) {
    const normalized = explicit.toLowerCase();
    if (normalized === 'development') return 'dev';
    if (normalized === 'production' || normalized === 'stable' || normalized === 'latest')
      return 'prod';
    if (normalized === 'beta' || normalized === 'alpha' || normalized === 'preview')
      return 'canary';
    return normalized.replace(/[^a-z0-9_-]/g, '');
  }

  const isDevMode =
    process.env.NODE_ENV === 'development' ||
    (process.resourcesPath && process.resourcesPath.includes('node_modules'));
  if (isDevMode) {
    return 'dev';
  }

  const updateChannel = normalizeOptionalString(process.env.AGLIT_UPDATE_CHANNEL);
  if (updateChannel) {
    const normalized = updateChannel.toLowerCase();
    if (!['latest', 'stable', 'prod', 'production', 'default'].includes(normalized)) {
      return 'canary';
    }
  }

  const userDataPath = (process.env.AGLIT_USER_DATA_PATH || '').toLowerCase();
  if (userDataPath.includes('canary')) {
    return 'canary';
  }

  return 'prod';
}

/**
 * Get the path where venvs should be extracted to.
 * Always extract to userData (writable, persists across updates, per-OS isolation).
 */
function getVenvDestPath() {
  const override = process.env.AGLIT_VENV_DEST_PATH;
  if (override && String(override).trim()) {
    const resolved = override.startsWith('~/')
      ? path.join(os.homedir(), override.slice(2))
      : override;
    return path.resolve(resolved);
  }

  return path.join(getUserDataPath(), 'python-venvs', getRuntimeChannel(), process.platform);
}

function getRuntimeToolsRoot() {
  const override = normalizeOptionalString(process.env.AGLIT_RUNTIME_TOOLS_ROOT);
  if (override) {
    const resolved = override.startsWith('~/')
      ? path.join(os.homedir(), override.slice(2))
      : override;
    return path.resolve(resolved);
  }
  return path.join(
    getUserDataPath(),
    'runtime-tools',
    getRuntimeChannel(),
    `${process.platform}-${process.arch}`
  );
}

function log(msg) {
  console.log(`[extract-venvs] ${msg}`);
}

function warn(msg) {
  console.warn(`[extract-venvs] ${msg}`);
}

function normalizeOptionalString(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function getAppPackageMetadata() {
  if (cachedAppPackageMetadata) {
    return cachedAppPackageMetadata;
  }

  const appPath = getAppInstallationPath();
  const candidates = [
    path.join(appPath, 'app.asar', 'package.json'),
    path.join(appPath, 'package.json'),
    path.join(appPath, '..', 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      const raw = fs.readFileSync(candidate, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        cachedAppPackageMetadata = parsed;
        return cachedAppPackageMetadata;
      }
    } catch {
      // continue
    }
  }
  cachedAppPackageMetadata = {};
  return cachedAppPackageMetadata;
}

function getRuntimeAssetConfig() {
  const metadata = getAppPackageMetadata();
  const raw =
    metadata && typeof metadata.runtimeAssets === 'object' ? metadata.runtimeAssets : null;
  if (!raw) {
    return { repo: null, tag: null, version: null };
  }
  const platformConfig =
    (raw && typeof raw[process.platform] === 'object' && raw[process.platform]) ||
    (raw && typeof raw.default === 'object' && raw.default) ||
    null;
  if (!platformConfig) {
    return { repo: null, tag: null, version: null };
  }
  return {
    repo: normalizeOptionalString(platformConfig.repo),
    tag: normalizeOptionalString(platformConfig.tag),
    version: normalizeOptionalString(platformConfig.version),
  };
}

function getAppVersion() {
  const envVersion =
    process.env.AGLIT_RUNTIME_ASSET_VERSION ||
    process.env.AGLIT_APP_VERSION ||
    process.env.npm_package_version;
  if (envVersion && String(envVersion).trim()) {
    return String(envVersion).trim();
  }

  const metadata = getAppPackageMetadata();
  if (metadata && metadata.version) {
    return String(metadata.version);
  }
  return null;
}

function resolveReleaseRepo() {
  const runtimeOverride =
    (process.platform === 'darwin' && process.env.AGLIT_RUNTIME_ASSET_REPO_MAC) ||
    (process.platform === 'win32' && process.env.AGLIT_RUNTIME_ASSET_REPO_WIN) ||
    (process.platform === 'linux' && process.env.AGLIT_RUNTIME_ASSET_REPO_LINUX) ||
    process.env.AGLIT_RUNTIME_ASSET_REPO;
  if (runtimeOverride && String(runtimeOverride).trim()) {
    return String(runtimeOverride).trim();
  }

  const releaseOverride =
    (process.platform === 'darwin' && process.env.AGLIT_RELEASE_REPO_MAC) ||
    (process.platform === 'win32' && process.env.AGLIT_RELEASE_REPO_WIN) ||
    (process.platform === 'linux' && process.env.AGLIT_RELEASE_REPO_LINUX) ||
    process.env.AGLIT_RELEASE_REPO;
  if (releaseOverride && String(releaseOverride).trim()) {
    return String(releaseOverride).trim();
  }

  const configuredRepo = getRuntimeAssetConfig().repo;
  if (configuredRepo) {
    return configuredRepo;
  }
  if (process.platform === 'darwin') {
    return 'Aglit-AI/desktop-app-release-mac-models';
  }
  if (process.platform === 'win32') {
    return 'Aglit-AI/desktop-app-release-win-models';
  }
  return 'Aglit-AI/desktop-app-release-linux-models';
}

function resolveRuntimeAssetTag() {
  const explicitTag = normalizeOptionalString(
    process.env.AGLIT_MODEL_ASSET_TAG || process.env.AGLIT_RUNTIME_ASSET_TAG
  );
  if (explicitTag) {
    return explicitTag;
  }

  const configuredRuntimeAssets = getRuntimeAssetConfig();
  const configuredTag = configuredRuntimeAssets.tag || configuredRuntimeAssets.version;
  if (configuredTag) {
    return configuredTag;
  }

  const explicitVersion = normalizeOptionalString(
    process.env.AGLIT_MODEL_ASSET_VERSION ||
      process.env.AGLIT_RUNTIME_ASSET_VERSION ||
      process.env.AGLIT_APP_VERSION
  );
  if (explicitVersion) {
    return explicitVersion.startsWith('v') ? explicitVersion : `v${explicitVersion}`;
  }
  return DEFAULT_RUNTIME_ASSET_TAG;
}

function resolveRuntimeAssetBaseUrl() {
  const override =
    process.env.AGLIT_RUNTIME_ASSET_BASE_URL ||
    process.env.AGLIT_VENV_ASSET_BASE_URL ||
    process.env.AGLIT_RUNTIME_ASSETS_URL;
  if (override && String(override).trim()) {
    return String(override).trim().replace(/\/+$/, '');
  }

  // Local packaged/canary runs from release*/win-unpacked often have staged runtime
  // assets in a sibling runtime-assets directory. Use it automatically when present.
  try {
    const appPath = getAppInstallationPath();
    const localAssetCandidates = [
      path.join(appPath, 'runtime-assets'),
      path.join(appPath, '..', 'runtime-assets'),
      path.join(appPath, '..', '..', 'runtime-assets'),
    ];
    for (const candidate of localAssetCandidates) {
      if (!candidate) {
        continue;
      }
      if (!fs.existsSync(candidate)) {
        continue;
      }
      try {
        const hasAnyArchive = ['vision.tar.gz'].some(name =>
          fs.existsSync(path.join(candidate, name))
        );
        if (!hasAnyArchive) {
          continue;
        }
      } catch {
        continue;
      }
      return pathToFileURL(path.resolve(candidate)).toString().replace(/\/+$/, '');
    }
  } catch {
    // Fall through to GitHub release URL resolution.
  }

  const tag = resolveRuntimeAssetTag();
  if (!tag) {
    return null;
  }
  const repo = resolveReleaseRepo();
  return `https://github.com/${repo}/releases/download/${tag}`;
}

function downloadFile(url, destination, depth = 0) {
  return new Promise(resolve => {
    if (url.startsWith('file://')) {
      try {
        const filePath = fileURLToPath(url);
        fs.copyFileSync(filePath, destination);
        return resolve(true);
      } catch (error) {
        warn(`Failed to copy local file ${url}: ${error.message}`);
        return resolve(false);
      }
    }

    if (depth > MAX_REDIRECTS) {
      warn(`Download exceeded redirect limit (${MAX_REDIRECTS}) for ${url}`);
      return resolve(false);
    }

    const client = url.startsWith('https:') ? https : http;
    const request = client.get(url, response => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        const redirectUrl = new URL(response.headers.location, url).toString();
        return resolve(downloadFile(redirectUrl, destination, depth + 1));
      }

      if (status >= 400) {
        warn(`Download failed (${status}) for ${url}`);
        response.resume();
        return resolve(false);
      }

      const tempPath = `${destination}.download`;
      const file = fs.createWriteStream(tempPath);
      response.pipe(file);
      file.on('finish', () => {
        file.close(() => {
          fs.rename(tempPath, destination, err => {
            if (err) {
              warn(`Failed to finalize download for ${url}: ${err.message}`);
              return resolve(false);
            }
            resolve(true);
          });
        });
      });
      response.on('error', err => {
        warn(`Download stream error for ${url}: ${err.message}`);
        file.close(() => fs.unlink(tempPath, () => resolve(false)));
      });
    });

    request.on('error', err => {
      warn(`Download request error for ${url}: ${err.message}`);
      resolve(false);
    });
  });
}

async function ensureArchiveAvailable(bundle, bundlePath, cacheDir, baseUrl) {
  const archivePath = path.join(bundlePath, bundle.archive);
  const forceDownload = process.env.AGLIT_FORCE_VENV_DOWNLOAD === '1';
  if (!forceDownload && fs.existsSync(archivePath)) {
    const localValid = await verifyArchiveChecksum(archivePath, bundle, {
      sidecarPath: null,
      label: `bundled archive ${bundle.archive}`,
    });
    if (localValid) {
      return archivePath;
    }
    warn(
      `Bundled archive checksum mismatch for ${bundle.archive}; falling back to runtime download.`
    );
  }

  const assetName = bundle.asset || bundle.archive;
  if (!baseUrl) {
    warn(`No runtime asset base URL configured; cannot download ${assetName}`);
    return null;
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const cachedPath = path.join(cacheDir, assetName);
  const sidecarPath = `${cachedPath}.sha256`;
  if (fs.existsSync(cachedPath)) {
    const cachedValid = await verifyArchiveChecksum(cachedPath, bundle, {
      sidecarPath,
      label: `cached archive ${assetName}`,
    });
    if (!cachedValid) {
      try {
        fs.rmSync(cachedPath, { force: true });
      } catch {}
      try {
        fs.rmSync(sidecarPath, { force: true });
      } catch {}
    }
  }

  if (!fs.existsSync(cachedPath)) {
    const downloadUrl = `${baseUrl}/${assetName}`;
    log(`📥 Downloading ${assetName} from ${downloadUrl}`);
    const downloaded = await downloadFile(downloadUrl, cachedPath);
    if (!downloaded) {
      return null;
    }

    const downloadedValid = await verifyArchiveChecksum(cachedPath, bundle, {
      sidecarPath,
      label: `downloaded archive ${assetName}`,
    });
    if (!downloadedValid) {
      try {
        fs.rmSync(cachedPath, { force: true });
      } catch {}
      try {
        fs.rmSync(sidecarPath, { force: true });
      } catch {}
      return null;
    }
  }
  return cachedPath;
}

function pruneOldRuntimeAssetCacheVersions(cacheRoot, currentVersion) {
  const keepVersionsRaw = process.env.AGLIT_VENV_CACHE_KEEP_VERSIONS || '3';
  const keepVersions = Math.max(1, Number.parseInt(keepVersionsRaw, 10) || 3);
  let entries = [];
  try {
    entries = fs
      .readdirSync(cacheRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => {
        const fullPath = path.join(cacheRoot, entry.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(fullPath).mtimeMs;
        } catch {}
        return { name: entry.name, fullPath, mtimeMs };
      });
  } catch {
    return;
  }

  const keep = new Set([currentVersion]);
  for (const entry of entries
    .filter(entry => entry.name !== currentVersion)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, Math.max(0, keepVersions - 1))) {
    keep.add(entry.name);
  }

  for (const entry of entries) {
    if (keep.has(entry.name)) continue;
    try {
      fs.rmSync(entry.fullPath, { recursive: true, force: true });
      log(`Pruned stale runtime asset cache: ${entry.fullPath}`);
    } catch (error) {
      warn(`Failed to prune stale runtime asset cache ${entry.fullPath}: ${error.message}`);
    }
  }
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

async function getFileSha256(filePath, sidecarPath = null) {
  if (sidecarPath && fs.existsSync(sidecarPath)) {
    try {
      const sidecarStat = fs.statSync(sidecarPath);
      const fileStat = fs.statSync(filePath);
      if (sidecarStat.mtimeMs >= fileStat.mtimeMs) {
        const cached = fs.readFileSync(sidecarPath, 'utf8').trim().toLowerCase();
        if (/^[a-f0-9]{64}$/.test(cached)) {
          return cached;
        }
      }
    } catch {
      // Recompute on any sidecar issues.
    }
  }

  const digest = await computeFileSha256(filePath);
  if (sidecarPath) {
    try {
      fs.writeFileSync(sidecarPath, `${digest}\n`, 'utf8');
    } catch {
      // Ignore cache write failures (e.g. read-only locations).
    }
  }
  return digest;
}

async function verifyArchiveChecksum(
  archivePath,
  bundle,
  { sidecarPath = null, label = 'archive' } = {}
) {
  const expected = String(bundle.sha256 || '')
    .trim()
    .toLowerCase();
  if (!expected) {
    return true;
  }
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    warn(`Invalid checksum format for ${bundle.name} (${expected}); skipping integrity check.`);
    return true;
  }

  try {
    const actual = await getFileSha256(archivePath, sidecarPath);
    if (actual === expected) {
      log(`✅ Checksum verified for ${label}`);
      return true;
    }
    warn(
      `Checksum mismatch for ${label}: expected ${expected.slice(0, 12)}..., got ${actual.slice(0, 12)}...`
    );
    return false;
  } catch (error) {
    warn(`Failed checksum verification for ${label}: ${error.message}`);
    return false;
  }
}

/**
 * Get the path to the bundled Python standalone in the app bundle.
 * This is where python-standalone lives regardless of where venvs are extracted.
 */
function getBundledPythonPath() {
  const appPath = getAppInstallationPath();
  // Packaged-like layout uses `<Resources>/python-standalone/...`.
  // Repo layout during local execution uses `<repo>/resources/python-standalone/...`.
  const candidateRoots = [getRuntimeToolsRoot(), appPath, path.join(appPath, 'resources')];
  for (const root of candidateRoots) {
    const candidate =
      process.platform === 'win32'
        ? path.join(root, 'python-standalone', 'python', 'python.exe')
        : path.join(root, 'python-standalone', 'python', 'bin', 'python3.11');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  // Default to the packaged-like location; callers will handle missing file.
  return process.platform === 'win32'
    ? path.join(appPath, 'python-standalone', 'python', 'python.exe')
    : path.join(appPath, 'python-standalone', 'python', 'bin', 'python3.11');
}

function getBundledPythonHome() {
  const bundledPython = getBundledPythonPath();
  return process.platform === 'win32'
    ? path.dirname(bundledPython)
    : path.resolve(path.dirname(bundledPython), '..');
}

function getBundledPythonEnv() {
  const env = { ...process.env };
  const bundledPythonHome = getBundledPythonHome();
  if (bundledPythonHome && fs.existsSync(bundledPythonHome)) {
    env.PYTHONHOME = bundledPythonHome;
    delete env.PYTHONPATH;
  }
  applyWindowsSystemPath(env);
  return env;
}

function applyWindowsSystemPath(env) {
  if (process.platform !== 'win32') {
    return env;
  }
  const systemRoot = env.SystemRoot || env.WINDIR || process.env.SystemRoot || process.env.WINDIR;
  if (!systemRoot) {
    return env;
  }

  const additions = [
    path.join(systemRoot, 'System32'),
    path.join(systemRoot, 'System32', 'Wbem'),
    path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
  ];
  const basePath = env.PATH || env.Path || process.env.PATH || process.env.Path || '';
  const existing = basePath.split(path.delimiter).filter(Boolean);
  const merged = [...additions, ...existing];
  const seen = new Set();
  const deduped = merged.filter(entry => {
    const key = entry.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  const nextPath = deduped.join(path.delimiter);
  env.PATH = nextPath;
  env.Path = nextPath;
  env.SystemRoot = env.SystemRoot || systemRoot;
  env.WINDIR = env.WINDIR || systemRoot;
  env.ComSpec = env.ComSpec || path.join(systemRoot, 'System32', 'cmd.exe');
  return env;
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
    if (!candidate) {
      continue;
    }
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

/**
 * Fix Python symlinks in a venv to point to the bundled Python in the app bundle.
 * After extraction to user data, the relative symlinks won't work, so we need
 * to relink them to the absolute path of python-standalone in the app bundle.
 */
function fixPythonSymlinks(venvPath) {
  if (process.platform === 'win32') {
    return false;
  }

  const binDir = path.join(venvPath, 'bin');
  if (!fs.existsSync(binDir)) {
    return false;
  }

  const bundledPython = getBundledPythonPath();
  if (!fs.existsSync(bundledPython)) {
    log(`⚠️  Bundled Python not found at ${bundledPython}`);
    return false;
  }

  // Python symlinks to fix: python, python3, python3.11
  const pythonLinks = ['python', 'python3', 'python3.11'];

  for (const linkName of pythonLinks) {
    const linkPath = path.join(binDir, linkName);
    try {
      const stats = fs.lstatSync(linkPath);
      if (stats.isSymbolicLink()) {
        // Remove old symlink and create new one pointing to bundled Python
        fs.unlinkSync(linkPath);
        fs.symlinkSync(bundledPython, linkPath);
      }
    } catch {
      // Link doesn't exist, skip
    }
  }

  // Keep pyvenv.cfg consistent with the symlink target.
  // If these drift (e.g. venv created with Homebrew Python but python symlink rewritten),
  // CPython can fail to locate stdlib and crash with:
  //   ModuleNotFoundError: No module named 'encodings'
  //
  // We still set PYTHONHOME in getBundledPythonEnv() for safety, but making the venv
  // self-consistent avoids hard failures when callers forget PYTHONHOME.
  try {
    const cfgPath = path.join(venvPath, 'pyvenv.cfg');
    if (fs.existsSync(cfgPath)) {
      const homeBin = path.dirname(bundledPython);
      const desired = {
        home: homeBin,
        executable: bundledPython,
        command: `${bundledPython} -m venv ${venvPath}`,
      };
      const normalized = fs.readFileSync(cfgPath, 'utf8').replace(/\r/g, '');
      const lines = normalized.split('\n');
      const out = [];
      const seen = new Set();
      for (const line of lines) {
        const trimmed = line.trim();
        const lower = trimmed.toLowerCase();
        if (lower.startsWith('home =')) {
          out.push(`home = ${desired.home}`);
          seen.add('home');
          continue;
        }
        if (lower.startsWith('executable =')) {
          out.push(`executable = ${desired.executable}`);
          seen.add('executable');
          continue;
        }
        if (lower.startsWith('command =')) {
          out.push(`command = ${desired.command}`);
          seen.add('command');
          continue;
        }
        out.push(line);
      }
      if (!seen.has('home')) out.push(`home = ${desired.home}`);
      if (!seen.has('executable')) out.push(`executable = ${desired.executable}`);
      if (!seen.has('command')) out.push(`command = ${desired.command}`);
      fs.writeFileSync(cfgPath, out.join('\n').trimEnd() + '\n', 'utf8');
    }
  } catch (err) {
    log(
      `⚠️  Failed to patch pyvenv.cfg for ${venvPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  return true;
}

function pathExistsOrSymlink(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a venv's python symlink points to our bundled Python.
 * In production, this must be an absolute path to the app bundle.
 * In dev, a relative path is acceptable.
 */
function isUsingBundledPython(pythonPath, destDir) {
  try {
    if (process.platform === 'win32') {
      if (!fs.existsSync(pythonPath)) {
        return false;
      }
      const venvPath = path.dirname(path.dirname(pythonPath));
      const cfgPath = path.join(venvPath, 'pyvenv.cfg');
      if (!fs.existsSync(cfgPath)) {
        return false;
      }

      const cfg = fs.readFileSync(cfgPath, 'utf8');
      const bundledPython = path.resolve(getBundledPythonPath()).toLowerCase();
      const normalized = cfg.replace(/\r/g, '');
      const homeLine = normalized
        .split('\n')
        .find(line => line.trim().toLowerCase().startsWith('home ='));
      const executableLine = normalized
        .split('\n')
        .find(line => line.trim().toLowerCase().startsWith('executable ='));
      const homeValue = homeLine ? homeLine.split('=').slice(1).join('=').trim() : '';
      const executableValue = executableLine
        ? executableLine.split('=').slice(1).join('=').trim()
        : '';

      const homeLooksBundled = homeValue.toLowerCase().includes('python-standalone\\python');
      const executableMatchesBundled = executableValue
        ? path.resolve(executableValue).toLowerCase() === bundledPython
        : true;
      return homeLooksBundled && executableMatchesBundled;
    }
    const stats = fs.lstatSync(pythonPath);
    if (!stats.isSymbolicLink()) {
      return false;
    }
    const target = fs.readlinkSync(pythonPath);
    const bundledPython = getBundledPythonPath();
    const isPackaged = process.resourcesPath && !process.resourcesPath.includes('node_modules');

    // In packaged mode, ONLY accept absolute path to bundled Python
    // Relative paths don't work when venvs are in user data but python-standalone is in app bundle
    if (isPackaged) {
      return target === bundledPython;
    }

    // In dev mode, accept either absolute or relative path
    const correctRelativePath = '../../../python-standalone/python/bin/python3.11';
    const linkOk = target === bundledPython || target === correctRelativePath;
    if (!linkOk) {
      return false;
    }

    // Also ensure pyvenv.cfg points at bundled Python. If these drift, venv startup can
    // crash with "No module named 'encodings'" unless PYTHONHOME is set.
    const venvPath = path.dirname(path.dirname(pythonPath));
    const cfgPath = path.join(venvPath, 'pyvenv.cfg');
    if (!fs.existsSync(cfgPath)) {
      return false;
    }
    const cfg = fs.readFileSync(cfgPath, 'utf8').replace(/\r/g, '');
    const homeLine = cfg.split('\n').find(line => line.trim().toLowerCase().startsWith('home ='));
    const executableLine = cfg
      .split('\n')
      .find(line => line.trim().toLowerCase().startsWith('executable ='));
    const homeValue = homeLine ? homeLine.split('=').slice(1).join('=').trim() : '';
    const executableValue = executableLine
      ? executableLine.split('=').slice(1).join('=').trim()
      : '';
    const expectedHome = path.dirname(bundledPython);
    const homeOk = homeValue ? path.resolve(homeValue) === path.resolve(expectedHome) : false;
    const exeOk = executableValue
      ? path.resolve(executableValue) === path.resolve(bundledPython)
      : true;
    return homeOk && exeOk;
  } catch {
    return false;
  }
}

function getRequiredModuleForVenv(venvName) {
  if (venvName === 'whisper') {
    return process.platform === 'darwin' ? 'mlx_whisper' : 'whisper';
  }
  if (venvName === 'kokoro-tts' && process.platform !== 'darwin') {
    return 'kokoro_onnx';
  }
  return null;
}

function verifyVenvDependencies(venvName, venvPath) {
  const requiredModule = getRequiredModuleForVenv(venvName);
  if (!requiredModule) {
    return true;
  }

  // Prefer a filesystem check first to avoid unnecessary process launches.
  // On Windows we still require a runtime probe because stale pyvenv.cfg can pass
  // file checks while failing at runtime once PYTHONHOME is set to bundled python.
  let moduleFoundOnDisk = false;
  try {
    const sitePackagesCandidates = [];
    if (process.platform === 'win32') {
      sitePackagesCandidates.push(path.join(venvPath, 'Lib', 'site-packages'));
    } else {
      const libDir = path.join(venvPath, 'lib');
      if (fs.existsSync(libDir)) {
        const pythonDirs = fs
          .readdirSync(libDir, { withFileTypes: true })
          .filter(ent => ent.isDirectory() && ent.name.startsWith('python'))
          .map(ent => path.join(libDir, ent.name, 'site-packages'));
        sitePackagesCandidates.push(...pythonDirs);
      }
    }

    for (const sitePackages of sitePackagesCandidates) {
      const initPath = path.join(sitePackages, requiredModule, '__init__.py');
      if (fs.existsSync(initPath)) {
        moduleFoundOnDisk = true;
        break;
      }
    }
  } catch {
    // Fall through to Python-based check.
  }

  const needsRuntimeProbe =
    process.platform === 'win32' || process.env.AGLIT_FORCE_VENV_RUNTIME_PROBE === '1';
  if (moduleFoundOnDisk && !needsRuntimeProbe) {
    return true;
  }

  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBinary = process.platform === 'win32' ? 'python.exe' : 'python3';
  const pythonPath = path.join(venvPath, binDir, pythonBinary);
  if (!fs.existsSync(pythonPath)) {
    return false;
  }

  const runtimeProbeCommand =
    process.platform === 'win32' && venvName === 'whisper'
      ? [
          'import importlib.util, sys',
          'import encodings',
          'import colorama, tqdm',
          "spec = importlib.util.find_spec('whisper')",
          "sys.exit(0 if (spec and hasattr(colorama, 'init')) else 1)",
        ].join('; ')
      : `import importlib.util, sys; import encodings; sys.exit(0 if importlib.util.find_spec('${requiredModule}') else 1)`;

  const result = spawnSync(pythonPath, ['-c', runtimeProbeCommand], {
    encoding: 'utf8',
    timeout: requiredModule === 'mlx_whisper' ? 60000 : 15000,
    windowsHide: true,
    env: getBundledPythonEnv(),
  });

  if (result.status === 0) {
    return true;
  }

  const stderr = (result.stderr || '').trim();
  log(
    `❌ ${venvName} extracted but runtime probe failed (${requiredModule})${stderr ? `: ${stderr}` : ''}`
  );
  return false;
}

/**
 * Extract a venv archive asynchronously to avoid blocking the event loop.
 * This allows other startup tasks to run in parallel.
 */
async function extractVenvAsync(archivePath, destDir, venvName, options = {}) {
  const venvPath = path.join(destDir, venvName);
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBinary = process.platform === 'win32' ? 'python.exe' : 'python3';
  const pythonPath = path.join(venvPath, binDir, pythonBinary);
  const force = Boolean(options.force);
  const forceFixSymlinks = process.env.AGLIT_FORCE_FIX_SYMLINKS === '1';
  const isWindows = process.platform === 'win32';

  // Skip if already extracted and valid with bundled Python
  // NOTE: `pythonPath` is usually a symlink. `existsSync` follows it, so a dangling symlink
  // appears as "missing" even though we can repair it. Use `lstatSync` to detect that case.
  if (!force && pathExistsOrSymlink(pythonPath)) {
    // Windows venvs ship a real python.exe and do not rely on relative symlinks.
    // The symlink repair logic below is POSIX-specific.
    if (isWindows) {
      const usesBundledPython = isUsingBundledPython(pythonPath, destDir);
      const result = spawnSync(pythonPath, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        env: getBundledPythonEnv(),
      });
      if (usesBundledPython && result.status === 0 && verifyVenvDependencies(venvName, venvPath)) {
        return { extracted: false, skipped: true };
      }
      if (!usesBundledPython) {
        log(`⚠️  [win32] ${venvName} is not pinned to bundled python, re-extracting...`);
      }

      log(`⚠️  [win32] ${venvName} invalid, re-extracting...`);
      try {
        fs.rmSync(venvPath, { recursive: true, force: true });
      } catch (error) {
        log(`⚠️  [win32] Failed to remove invalid ${venvName} venv (${error.message})`);
        return { extracted: false, skipped: false, failed: true };
      }
    } else if (!isUsingBundledPython(pythonPath, destDir)) {
      // Try to fix symlinks first before re-extracting (much faster).
      // Required in BOTH packaged and dev runs because venvs are extracted into userData
      // (relative symlinks like ../../../python-standalone/... won't resolve from there).
      log(`🔗 ${venvName} has incorrect/broken symlinks, fixing...`);
      if (fixPythonSymlinks(venvPath) || forceFixSymlinks) {
        const result = spawnSync(pythonPath, ['--version'], {
          encoding: 'utf8',
          timeout: 5000,
          // Extracted venvs often rely on bundled python-build-standalone; without PYTHONHOME,
          // Python can fail to import `encodings` and crash at startup.
          env: getBundledPythonEnv(),
        });
        if (result.status === 0 && verifyVenvDependencies(venvName, venvPath)) {
          log(`✅ ${venvName} symlinks fixed successfully`);
          return { extracted: false, skipped: true, fixed: true };
        }
      }

      // Symlink fix failed, need to re-extract.
      log(`⚠️  ${venvName} symlink fix failed, re-extracting...`);
      fs.rmSync(venvPath, { recursive: true, force: true });
    } else {
      const result = spawnSync(pythonPath, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        env: getBundledPythonEnv(),
      });
      if (result.status === 0) {
        if (verifyVenvDependencies(venvName, venvPath)) {
          // Already extracted and using bundled Python with required modules
          return { extracted: false, skipped: true };
        }
        log(`⚠️  ${venvName} missing required runtime modules, re-extracting...`);
        fs.rmSync(venvPath, { recursive: true, force: true });
      } else {
        // Invalid venv, remove and re-extract
        log(`⚠️  ${venvName} invalid, re-extracting...`);
        fs.rmSync(venvPath, { recursive: true, force: true });
      }
    }
  }

  if (force && fs.existsSync(venvPath)) {
    fs.rmSync(venvPath, { recursive: true, force: true });
  }

  log(`📦 Extracting ${venvName}...`);
  const startTime = Date.now();

  // Extract the archive ASYNCHRONOUSLY to not block the event loop
  return new Promise(resolve => {
    const tarExecutable = resolveTarExecutable();
    const tarProcess = spawn(tarExecutable, ['-xzf', archivePath, '-C', destDir], {
      stdio: 'pipe',
      windowsHide: process.platform === 'win32',
      env: applyWindowsSystemPath({ ...process.env }),
    });

    let stderr = '';
    tarProcess.stderr?.on('data', data => {
      stderr += data.toString();
    });

    tarProcess.on('close', code => {
      if (code !== 0) {
        log(`❌ Failed to extract ${venvName}: ${stderr}`);
        resolve({ extracted: false, skipped: false, failed: true });
        return;
      }

      // Verify extraction
      // After extraction into userData, venv metadata can drift (symlinks/cfg pointing at
      // a different Python). Fix both symlinks and pyvenv.cfg so the venv is self-consistent.
      if (
        !isWindows &&
        (forceFixSymlinks ||
          (pathExistsOrSymlink(pythonPath) && !isUsingBundledPython(pythonPath, destDir)))
      ) {
        if (fixPythonSymlinks(venvPath)) {
          log(`🔗 ${venvName} symlinks fixed to use bundled Python`);
        } else if (forceFixSymlinks) {
          log(`⚠️  ${venvName} symlink fix failed - STT/TTS may not work`);
        }
      }

      if (!fs.existsSync(pythonPath)) {
        log(`❌ ${venvName} extracted but Python not found at ${pythonPath}`);
        resolve({ extracted: false, skipped: false, failed: true });
        return;
      }

      if (!verifyVenvDependencies(venvName, venvPath)) {
        resolve({ extracted: false, skipped: false, failed: true });
        return;
      }

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      log(`✅ ${venvName} extracted (${elapsed}s)`);
      resolve({ extracted: true, skipped: false });
    });

    tarProcess.on('error', err => {
      log(`❌ Failed to spawn tar (${tarExecutable}) for ${venvName}: ${err.message}`);
      resolve({ extracted: false, skipped: false, failed: true });
    });
  });
}

async function main() {
  const appPath = getAppInstallationPath();
  const runtimeToolsRoot = getRuntimeToolsRoot();
  const runtimeToolsBundlePath = path.join(runtimeToolsRoot, 'python-venvs', process.platform);
  const runtimeToolsManifestPath = path.join(runtimeToolsBundlePath, 'manifest.json');
  // Prefer canonical Resources-style layout first, then dev repo layout.
  const hasRuntimeToolsBundleLayout = fs.existsSync(runtimeToolsManifestPath);
  const hasCanonicalBundleLayout = fs.existsSync(
    path.join(appPath, 'python-venvs', process.platform, 'manifest.json')
  );
  const bundlePath = hasRuntimeToolsBundleLayout
    ? runtimeToolsBundlePath
    : hasCanonicalBundleLayout
      ? path.join(appPath, 'python-venvs', process.platform)
      : path.join(appPath, 'resources', 'python-venvs', process.platform);
  const manifestPath = path.join(bundlePath, 'manifest.json');
  const baseUrl = resolveRuntimeAssetBaseUrl();
  const assetVersion = getAppVersion() || 'unknown';

  // Check if bundles exist
  if (!fs.existsSync(manifestPath)) {
    log(`No bundled venvs found (manifest.json missing for ${process.platform})`);
    return { extracted: 0, skipped: 0, failed: 0 };
  }

  // Read manifest
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const bundles = Array.isArray(manifest.bundles) ? manifest.bundles : [];
  if (manifest.platform && manifest.platform !== process.platform) {
    const bundleCount = bundles.length;
    log(
      `⚠️  Bundled venvs are for ${manifest.platform}, but current platform is ${process.platform}. ` +
        'Skipping extraction.'
    );
    return { extracted: 0, skipped: 0, failed: bundleCount };
  }

  log(`Found ${bundles.length} bundled venv(s) for ${manifest.platform}`);

  // Ensure destination exists
  const destPath = getVenvDestPath();
  fs.mkdirSync(destPath, { recursive: true });
  const cacheDir = path.join(
    getUserDataPath(),
    'python-venvs-cache',
    getRuntimeChannel(),
    process.platform,
    assetVersion
  );
  const cacheRoot = path.dirname(cacheDir);
  pruneOldRuntimeAssetCacheVersions(cacheRoot, assetVersion);

  const manifestFingerprint = JSON.stringify({
    version: manifest.version,
    platform: manifest.platform,
    bundles: bundles.map(bundle => ({
      name: bundle.name,
      archive: bundle.archive,
      asset: bundle.asset || bundle.archive,
      size: bundle.size,
      sha256: bundle.sha256 || null,
    })),
  });
  const statePath = path.join(destPath, '.bundle-manifest.json');
  let forceReextract = process.env.AGLIT_FORCE_VENV_REEXTRACT === '1';
  if (fs.existsSync(statePath)) {
    try {
      const previous = fs.readFileSync(statePath, 'utf8');
      if (previous !== manifestFingerprint) {
        forceReextract = true;
      }
    } catch {
      forceReextract = true;
    }
  } else {
    forceReextract = true;
  }
  if (forceReextract) {
    log('🔄 Bundle manifest changed; forcing venv re-extraction.');
  } else {
    log('✅ Bundle manifest unchanged; validating and reusing existing extracted venvs.');
  }

  // Extract each bundle - run ALL extractions in parallel to not block event loop
  // This allows initializeServices to run concurrently
  const extractionPromises = [];

  for (const bundle of bundles) {
    const bundleName = typeof bundle?.name === 'string' ? bundle.name : '';
    const archiveName = typeof bundle?.archive === 'string' ? bundle.archive : '';
    const assetName = typeof bundle?.asset === 'string' ? bundle.asset : archiveName;
    if (
      DISABLED_STARTUP_VENV_NAMES.has(bundleName) ||
      DISABLED_STARTUP_VENV_ARCHIVES.has(archiveName) ||
      DISABLED_STARTUP_VENV_ARCHIVES.has(assetName)
    ) {
      log(`Skipping disabled startup venv bundle: ${bundleName || archiveName || assetName}`);
      extractionPromises.push(Promise.resolve({ extracted: false, skipped: true, failed: false }));
      continue;
    }

    if (bundle?.name === 'vision' && !EXTRACT_VISION_VENV_ON_STARTUP) {
      log('Skipping optional vision venv extraction on startup');
      extractionPromises.push(Promise.resolve({ extracted: false, skipped: true, failed: false }));
      continue;
    }

    extractionPromises.push(
      (async () => {
        const archivePath = await ensureArchiveAvailable(bundle, bundlePath, cacheDir, baseUrl);
        if (!archivePath) {
          log(`⚠️  Archive not available: ${bundle.archive}`);
          return { extracted: false, skipped: false, failed: true };
        }
        return extractVenvAsync(archivePath, destPath, bundle.name, { force: forceReextract });
      })()
    );
  }

  // Wait for all extractions to complete
  const results = await Promise.all(extractionPromises);

  // Tally results
  let extracted = 0;
  let skipped = 0;
  let failed = 0;

  for (const result of results) {
    if (result.extracted) extracted++;
    else if (result.skipped) skipped++;
    else if (result.failed) failed++;
  }

  log(`\nSummary: ${extracted} extracted, ${skipped} already present, ${failed} failed`);

  if (failed === 0) {
    try {
      fs.writeFileSync(statePath, manifestFingerprint);
    } catch (error) {
      warn(`Failed to write venv manifest state: ${error.message}`);
    }
  }
  return { extracted, skipped, failed };
}

// Run if called directly
if (require.main === module) {
  main()
    .then(result => {
      if (result.failed > 0) {
        process.exit(1);
      }
    })
    .catch(err => {
      console.error('Extraction failed:', err);
      process.exit(1);
    });
}

module.exports = { main, getAppInstallationPath, getVenvDestPath };
