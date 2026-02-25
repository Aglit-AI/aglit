#!/usr/bin/env node

/**
 * Ensure bundled avatar models (dist/models) are available at runtime from
 * the runtime-assets release channel instead of shipping inside app.asar.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { fileURLToPath, pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const MAX_REDIRECTS = 5;
const RUNTIME_ASSET_MANIFEST_NAME = 'runtime-assets-manifest.json';
const DEFAULT_RUNTIME_ASSET_TAG = 'models';
const DEFAULT_RUNTIME_MODELS_ARCHIVE_NAME = 'dist-models.tar.gz';
const DEFAULT_RUNTIME_ASSET_REPOS = {
  darwin: 'Aglit-AI/desktop-app-release-mac-models',
  win32: 'Aglit-AI/desktop-app-release-win-models',
  linux: 'Aglit-AI/desktop-app-release-linux-models',
};

let cachedAppPackageMetadata = null;

function log(msg) {
  console.log(`[runtime-models] ${msg}`);
}

function warn(msg) {
  console.warn(`[runtime-models] ${msg}`);
}

function normalizeOptionalString(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function resolveHomePath(input) {
  if (!input) return input;
  if (input === '~') return os.homedir();
  if (input.startsWith('~/')) return path.join(os.homedir(), input.slice(2));
  return input;
}

function getUserDataPath() {
  const override = normalizeOptionalString(process.env.AGLIT_USER_DATA_PATH);
  if (override) {
    return path.resolve(resolveHomePath(override));
  }

  const isDevMode =
    process.env.NODE_ENV === 'development' ||
    (process.resourcesPath && process.resourcesPath.includes('node_modules'));
  const appName = isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI';

  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  if (process.platform === 'win32') {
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

function getRuntimeModelsRoot() {
  const override = normalizeOptionalString(process.env.AGLIT_RUNTIME_MODELS_ROOT);
  if (override) {
    return path.resolve(resolveHomePath(override));
  }

  return path.join(
    getUserDataPath(),
    'models',
    'bundled-runtime',
    getRuntimeChannel(),
    `${process.platform}-${process.arch}`
  );
}

function getRuntimeModelsStatePath(runtimeModelsRoot) {
  return path.join(runtimeModelsRoot, '.runtime-models-state.json');
}

function getRuntimeAssetCacheDir(fingerprint) {
  const cacheTag = normalizeOptionalString(fingerprint) || 'default';
  return path.join(getUserDataPath(), 'runtime-assets-cache', getRuntimeChannel(), cacheTag);
}

function getAppInstallationPath() {
  const override = normalizeOptionalString(process.env.AGLIT_AI_PATH);
  if (override) {
    const resolved = path.resolve(resolveHomePath(override));
    if (fs.existsSync(resolved)) {
      return resolved;
    }
  }

  const packagedRuntime =
    process.resourcesPath &&
    !process.resourcesPath.includes('node_modules') &&
    !process.resourcesPath.includes('dev-electron-dist') &&
    (fs.existsSync(path.join(process.resourcesPath, 'app.asar')) ||
      fs.existsSync(path.join(process.resourcesPath, 'app.asar.unpacked')));
  if (packagedRuntime) {
    return process.resourcesPath;
  }

  const devCandidates = [
    process.cwd(),
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
    path.resolve(__dirname, '..', '..', '..', '..'),
  ];
  for (const candidate of devCandidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }

  return path.resolve(__dirname, '..');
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

function resolveRuntimeAssetRepo() {
  const override =
    (process.platform === 'darwin' && process.env.AGLIT_RUNTIME_ASSET_REPO_MAC) ||
    (process.platform === 'win32' && process.env.AGLIT_RUNTIME_ASSET_REPO_WIN) ||
    (process.platform === 'linux' && process.env.AGLIT_RUNTIME_ASSET_REPO_LINUX) ||
    process.env.AGLIT_RUNTIME_ASSET_REPO;
  const normalizedOverride = normalizeOptionalString(override);
  if (normalizedOverride) {
    return normalizedOverride;
  }

  const configuredRepo = getRuntimeAssetConfig().repo;
  if (configuredRepo) {
    return configuredRepo;
  }
  return DEFAULT_RUNTIME_ASSET_REPOS[process.platform] || DEFAULT_RUNTIME_ASSET_REPOS.darwin;
}

function resolveRuntimeAssetTag() {
  const explicitTag = normalizeOptionalString(process.env.AGLIT_RUNTIME_ASSET_TAG);
  if (explicitTag) {
    return explicitTag;
  }

  const configured = getRuntimeAssetConfig();
  const configuredTag = configured.tag || configured.version;
  if (configuredTag) {
    return configuredTag;
  }

  const explicitVersion = normalizeOptionalString(process.env.AGLIT_RUNTIME_ASSET_VERSION);
  if (explicitVersion) {
    return explicitVersion.startsWith('v') ? explicitVersion : `v${explicitVersion}`;
  }

  return DEFAULT_RUNTIME_ASSET_TAG;
}

function resolveRuntimeAssetBaseUrl() {
  const override = normalizeOptionalString(
    process.env.AGLIT_RUNTIME_ASSET_BASE_URL ||
      process.env.AGLIT_RUNTIME_ASSETS_URL ||
      process.env.AGLIT_VENV_ASSET_BASE_URL
  );
  if (override) {
    return override.replace(/\/+$/, '');
  }

  try {
    const appPath = getAppInstallationPath();
    const localCandidates = [
      path.join(appPath, 'runtime-assets'),
      path.join(appPath, '..', 'runtime-assets'),
      path.join(appPath, '..', '..', 'runtime-assets'),
    ];
    for (const candidate of localCandidates) {
      if (!candidate || !fs.existsSync(candidate)) {
        continue;
      }
      if (
        fs.existsSync(path.join(candidate, RUNTIME_ASSET_MANIFEST_NAME)) ||
        fs.readdirSync(candidate).some(name => name.endsWith('.tar.gz'))
      ) {
        return pathToFileURL(path.resolve(candidate)).toString().replace(/\/+$/, '');
      }
    }
  } catch {
    // fall through
  }

  const repo = resolveRuntimeAssetRepo();
  const tag = resolveRuntimeAssetTag();
  return `https://github.com/${repo}/releases/download/${tag}`;
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonFile(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function downloadFile(url, destination, depth = 0) {
  return new Promise(resolve => {
    if (url.startsWith('file://')) {
      try {
        const sourcePath = fileURLToPath(url);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(sourcePath, destination);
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

    fs.mkdirSync(path.dirname(destination), { recursive: true });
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
      file.on('error', err => {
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

function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    while (true) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead <= 0) {
        break;
      }
      hash.update(bytesRead === buffer.length ? buffer : buffer.slice(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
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
      // continue
    }
  }
  return 'tar';
}

function extractArchive({ archivePath, destination }) {
  fs.mkdirSync(destination, { recursive: true });
  const tarExecutable = resolveTarExecutable();
  const result = spawnSync(tarExecutable, ['-xzf', archivePath, '-C', destination], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(
      `Failed extracting runtime models archive (${archivePath}).\n` +
        `stdout:\n${(result.stdout || '').trim()}\n` +
        `stderr:\n${(result.stderr || '').trim()}`
    );
  }
}

function hasRuntimeModelsInstallation(runtimeModelsRoot) {
  try {
    if (!fs.existsSync(runtimeModelsRoot)) {
      return false;
    }
    const entries = fs.readdirSync(runtimeModelsRoot);
    return entries.some(
      entry => entry.toLowerCase().endsWith('.vrm') || entry.toLowerCase().endsWith('.fbx')
    );
  } catch {
    return false;
  }
}

function resolveModelsArchiveEntry(manifest) {
  const preferredName =
    normalizeOptionalString(process.env.AGLIT_RUNTIME_MODELS_ARCHIVE_NAME) ||
    DEFAULT_RUNTIME_MODELS_ARCHIVE_NAME;

  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  const exact = assets.find(entry => entry && entry.name === preferredName);
  if (exact) {
    return {
      name: exact.name,
      sha256: typeof exact.sha256 === 'string' ? exact.sha256.trim().toLowerCase() : null,
    };
  }

  const inferred =
    assets.find(
      entry =>
        entry &&
        typeof entry.name === 'string' &&
        /dist-models.*\.tar\.gz$/i.test(entry.name.trim())
    ) || null;
  if (inferred) {
    return {
      name: inferred.name,
      sha256: typeof inferred.sha256 === 'string' ? inferred.sha256.trim().toLowerCase() : null,
    };
  }

  return {
    name: preferredName,
    sha256: null,
    inferred: true,
  };
}

async function downloadRuntimeAssetManifest({ baseUrl, cacheDir }) {
  const manifestPath = path.join(cacheDir, RUNTIME_ASSET_MANIFEST_NAME);
  const manifestUrl = `${baseUrl}/${RUNTIME_ASSET_MANIFEST_NAME}`;
  const downloaded = await downloadFile(manifestUrl, manifestPath);
  if (!downloaded || !fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    return readJsonFile(manifestPath);
  } catch (error) {
    warn(`Invalid runtime asset manifest at ${manifestPath}: ${error.message}`);
    return null;
  }
}

function findExtractedPayloadRoot(stagingRoot) {
  const directEntries = fs.readdirSync(stagingRoot, { withFileTypes: true });
  const hasModelFiles = directEntries.some(
    entry =>
      entry.isFile() &&
      (entry.name.toLowerCase().endsWith('.vrm') || entry.name.toLowerCase().endsWith('.fbx'))
  );
  if (hasModelFiles) {
    return stagingRoot;
  }

  const modelsDir = path.join(stagingRoot, 'models');
  if (fs.existsSync(modelsDir)) {
    return modelsDir;
  }

  if (directEntries.length === 1 && directEntries[0].isDirectory()) {
    const nested = path.join(stagingRoot, directEntries[0].name);
    if (fs.existsSync(nested)) {
      return nested;
    }
  }

  return stagingRoot;
}

function shouldSkipEnsureFromState({ runtimeModelsRoot, remoteManifest, archiveEntry }) {
  if (!hasRuntimeModelsInstallation(runtimeModelsRoot)) {
    return false;
  }

  const statePath = getRuntimeModelsStatePath(runtimeModelsRoot);
  if (!fs.existsSync(statePath)) {
    return false;
  }
  try {
    const state = readJsonFile(statePath);
    const stateFingerprint = normalizeOptionalString(state?.fingerprint);
    const remoteFingerprint = normalizeOptionalString(remoteManifest?.fingerprint);
    if (stateFingerprint && remoteFingerprint && stateFingerprint === remoteFingerprint) {
      return true;
    }

    if (
      normalizeOptionalString(state?.archiveName) === normalizeOptionalString(archiveEntry?.name) &&
      normalizeOptionalString(state?.archiveSha256) &&
      normalizeOptionalString(archiveEntry?.sha256) &&
      normalizeOptionalString(state?.archiveSha256) ===
        normalizeOptionalString(archiveEntry?.sha256)
    ) {
      return true;
    }
  } catch {
    // force refresh
  }
  return false;
}

async function ensureRuntimeModels(options = {}) {
  const logPrefix = normalizeOptionalString(options.logPrefix) || null;
  const scopedLog = message => (logPrefix ? log(`${logPrefix} ${message}`) : log(message));
  const scopedWarn = message => (logPrefix ? warn(`${logPrefix} ${message}`) : warn(message));

  const runtimeModelsRoot = getRuntimeModelsRoot();
  if (String(process.env.AGLIT_DISABLE_RUNTIME_MODELS_DOWNLOAD || '').trim() === '1') {
    if (hasRuntimeModelsInstallation(runtimeModelsRoot)) {
      process.env.AGLIT_RUNTIME_MODELS_ROOT = runtimeModelsRoot;
      return true;
    }
    scopedWarn('Runtime model download disabled by AGLIT_DISABLE_RUNTIME_MODELS_DOWNLOAD=1');
    return false;
  }

  const baseUrl = resolveRuntimeAssetBaseUrl();
  const manifestCacheDir = path.join(
    getRuntimeAssetCacheDir('manifest'),
    process.platform,
    process.arch
  );
  const remoteManifest = await downloadRuntimeAssetManifest({
    baseUrl,
    cacheDir: manifestCacheDir,
  });

  if (!remoteManifest) {
    if (hasRuntimeModelsInstallation(runtimeModelsRoot)) {
      scopedWarn(
        `Unable to download runtime asset manifest from ${baseUrl}/${RUNTIME_ASSET_MANIFEST_NAME}; using existing installed models.`
      );
      process.env.AGLIT_RUNTIME_MODELS_ROOT = runtimeModelsRoot;
      return true;
    }
    scopedWarn(
      `Unable to download runtime asset manifest from ${baseUrl}/${RUNTIME_ASSET_MANIFEST_NAME}`
    );
    return false;
  }

  const archiveEntry = resolveModelsArchiveEntry(remoteManifest);
  if (!archiveEntry || !archiveEntry.name) {
    if (hasRuntimeModelsInstallation(runtimeModelsRoot)) {
      scopedWarn(
        'Runtime asset manifest did not include a dist/models archive; using existing installed models.'
      );
      process.env.AGLIT_RUNTIME_MODELS_ROOT = runtimeModelsRoot;
      return true;
    }
    scopedWarn('Runtime asset manifest did not include a dist/models archive.');
    return false;
  }
  if (archiveEntry.inferred) {
    scopedWarn(
      `Runtime asset manifest missing explicit dist/models metadata; trying ${archiveEntry.name}`
    );
  }

  if (shouldSkipEnsureFromState({ runtimeModelsRoot, remoteManifest, archiveEntry })) {
    process.env.AGLIT_RUNTIME_MODELS_ROOT = runtimeModelsRoot;
    return true;
  }

  const cacheDir = getRuntimeAssetCacheDir(remoteManifest.fingerprint || archiveEntry.name);
  const archivePath = path.join(cacheDir, archiveEntry.name);
  fs.mkdirSync(cacheDir, { recursive: true });

  if (!fs.existsSync(archivePath)) {
    const downloadUrl = `${baseUrl}/${archiveEntry.name}`;
    scopedLog(`Downloading runtime models archive ${archiveEntry.name} from ${downloadUrl}`);
    const downloaded = await downloadFile(downloadUrl, archivePath);
    if (!downloaded) {
      if (hasRuntimeModelsInstallation(runtimeModelsRoot)) {
        scopedWarn(`Failed downloading ${downloadUrl}; using existing installed models.`);
        process.env.AGLIT_RUNTIME_MODELS_ROOT = runtimeModelsRoot;
        return true;
      }
      scopedWarn(`Failed downloading runtime models archive: ${downloadUrl}`);
      return false;
    }
  }

  if (archiveEntry.sha256 && /^[a-f0-9]{64}$/i.test(archiveEntry.sha256)) {
    const actualSha = computeFileSha256(archivePath);
    if (actualSha.toLowerCase() !== archiveEntry.sha256.toLowerCase()) {
      scopedWarn(
        `Checksum mismatch for ${archiveEntry.name}: expected ${archiveEntry.sha256.slice(
          0,
          12
        )}..., got ${actualSha.slice(0, 12)}...`
      );
      try {
        fs.rmSync(archivePath, { force: true });
      } catch {}
      return false;
    }
  }

  const tempRoot = `${runtimeModelsRoot}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.mkdirSync(tempRoot, { recursive: true });
    extractArchive({ archivePath, destination: tempRoot });

    const payloadRoot = findExtractedPayloadRoot(tempRoot);
    if (!fs.existsSync(payloadRoot)) {
      throw new Error(`Extracted runtime models payload missing at ${payloadRoot}`);
    }

    const payloadEntries = fs.readdirSync(payloadRoot, { withFileTypes: true });
    const hasModelFiles = payloadEntries.some(
      entry =>
        entry.isFile() &&
        (entry.name.toLowerCase().endsWith('.vrm') || entry.name.toLowerCase().endsWith('.fbx'))
    );
    if (!hasModelFiles) {
      throw new Error(
        `Runtime models payload did not contain expected .vrm/.fbx files (${payloadRoot})`
      );
    }

    fs.rmSync(runtimeModelsRoot, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(runtimeModelsRoot), { recursive: true });
    fs.cpSync(payloadRoot, runtimeModelsRoot, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });

    writeJsonFile(getRuntimeModelsStatePath(runtimeModelsRoot), {
      fingerprint: normalizeOptionalString(remoteManifest.fingerprint),
      archiveName: archiveEntry.name,
      archiveSha256: normalizeOptionalString(archiveEntry.sha256),
      ensuredAt: new Date().toISOString(),
      sourceBaseUrl: baseUrl,
    });
    process.env.AGLIT_RUNTIME_MODELS_ROOT = runtimeModelsRoot;
    return true;
  } catch (error) {
    scopedWarn(`Failed ensuring runtime models: ${error.message}`);
    return false;
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  }
}

async function main() {
  const success = await ensureRuntimeModels();
  if (!success) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(
      `[runtime-models] Fatal error: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exit(1);
  });
}

module.exports = {
  ensureRuntimeModels,
  getRuntimeModelsRoot,
  resolveRuntimeAssetBaseUrl,
  resolveRuntimeAssetRepo,
  resolveRuntimeAssetTag,
};
