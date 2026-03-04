#!/usr/bin/env node
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');

/**
 * Get the Electron app directory where Python venvs should be installed.
 * This script is at packages/desktop-app/scripts/setup-vision-assets.js
 * Go up 1 level to get to packages/desktop-app/
 */
function getAppDirectory() {
  return path.resolve(__dirname, '..');
}

function getUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    if (override.startsWith('~/')) {
      return path.join(os.homedir(), override.slice(2));
    }
    if (override.startsWith('~')) {
      return path.join(os.homedir(), override.slice(1));
    }
    return override;
  }

  const appName = process.env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)';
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

function getRuntimeToolsRoot() {
  const override = normalizeOptionalString(process.env.AGLIT_RUNTIME_TOOLS_ROOT);
  if (override) {
    if (override.startsWith('~/')) {
      return path.join(os.homedir(), override.slice(2));
    }
    if (override.startsWith('~')) {
      return path.join(os.homedir(), override.slice(1));
    }
    return path.resolve(override);
  }
  return path.join(
    getUserDataPath(),
    'runtime-tools',
    getRuntimeChannel(),
    `${process.platform}-${process.arch}`
  );
}

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_RUNTIME_ASSET_TAG = 'models';

function normalizeOptionalString(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function getRuntimeAssetConfig() {
  const packageJsonPath = path.join(getAppDirectory(), 'package.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    const runtimeAssets =
      parsed && typeof parsed.runtimeAssets === 'object' ? parsed.runtimeAssets : null;
    if (!runtimeAssets) {
      return { repo: null, tag: null, version: null };
    }
    const platformConfig = runtimeAssets[process.platform] || runtimeAssets.default || null;
    if (!platformConfig || typeof platformConfig !== 'object') {
      return { repo: null, tag: null, version: null };
    }
    return {
      repo: normalizeOptionalString(platformConfig.repo),
      tag: normalizeOptionalString(platformConfig.tag),
      version: normalizeOptionalString(platformConfig.version),
    };
  } catch {
    return { repo: null, tag: null, version: null };
  }
}

function resolveRuntimeAssetRepo() {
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

  const versionHint = normalizeOptionalString(
    process.env.AGLIT_MODEL_ASSET_VERSION ||
      process.env.AGLIT_RUNTIME_ASSET_VERSION ||
      process.env.AGLIT_APP_VERSION
  );
  if (versionHint) {
    return versionHint.startsWith('v') ? versionHint : `v${versionHint}`;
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

  const repo = resolveRuntimeAssetRepo();
  const tag = resolveRuntimeAssetTag();
  if (!repo || !tag) {
    return null;
  }
  return `https://github.com/${repo}/releases/download/${tag}`;
}

function resolveVisionPaths() {
  const candidates = [
    path.join(__dirname, '..', 'resources', 'vision'),
    path.join(__dirname, '..', '..', 'resources', 'vision'),
    path.resolve(__dirname, '../../resources/vision'),
    path.resolve(__dirname, '../../../resources/vision'),
    path.resolve(process.cwd(), 'packages', 'desktop-app', 'resources', 'vision'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return {
        visionDir: dir,
        requirementsPath: path.join(dir, 'requirements.txt'),
      };
    }
  }
  const fallback = candidates[0];
  return {
    visionDir: fallback,
    requirementsPath: path.join(fallback, 'requirements.txt'),
  };
}

const { visionDir, requirementsPath } = resolveVisionPaths();
const defaultModelName = 'yolov8n.pt';
const runtimeAssetBaseUrl = resolveRuntimeAssetBaseUrl();
const defaultModelUrl =
  process.env.AGLIT_VISION_MODEL_URL ||
  (runtimeAssetBaseUrl ? `${runtimeAssetBaseUrl}/yolov8n.pt` : null);
const defaultImageModelName = 'mobilenetv2-7.onnx';
const defaultImageLabelsName = 'imagenet-simple-labels.json';
const defaultImageModelUrl =
  process.env.AGLIT_VISION_IMAGE_MODEL_URL ||
  (runtimeAssetBaseUrl ? `${runtimeAssetBaseUrl}/mobilenetv2-7.onnx` : null);
const defaultImageLabelsUrl =
  process.env.AGLIT_VISION_IMAGE_LABELS_URL ||
  (runtimeAssetBaseUrl ? `${runtimeAssetBaseUrl}/imagenet-simple-labels.json` : null);
const venvDir = path.join(
  getUserDataPath(),
  'python-venvs',
  getRuntimeChannel(),
  process.platform,
  'vision'
);
const venvModelsDir = path.join(venvDir, 'models');
const defaultModelPath = path.join(venvModelsDir, defaultModelName);
const defaultImageModelPath = path.join(venvModelsDir, defaultImageModelName);
const defaultImageLabelsPath = path.join(venvModelsDir, defaultImageLabelsName);
const MAX_REDIRECTS = 5;
const bundledPythonHome = getBundledPythonHome();
const isPackagedRuntime =
  Boolean(process.resourcesPath) && !String(process.resourcesPath).includes('node_modules');

function log(msg, prefix = '[setup-vision-assets]') {
  console.log(`${prefix} ${msg}`);
}

function warn(msg, prefix = '[setup-vision-assets]') {
  console.warn(`${prefix} ${msg}`);
}

function resolvePythonExec(prefix) {
  if (process.env.AGLIT_VISION_PYTHON && process.env.AGLIT_VISION_PYTHON.trim().length > 0) {
    return process.env.AGLIT_VISION_PYTHON.trim();
  }

  const bundledPython = getBundledPythonExec();
  if (bundledPython) {
    return bundledPython;
  }

  if (isPackagedRuntime) {
    warn(
      'Bundled Python runtime was not found. Packaged builds do not fall back to system Python.',
      prefix
    );
    return null;
  }

  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push('/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11');
    candidates.push('/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12');
    candidates.push('/opt/homebrew/bin/python3.11');
    candidates.push('/opt/homebrew/bin/python3.12');
    candidates.push('/usr/local/bin/python3.11');
    candidates.push('/usr/local/bin/python3.12');
  }

  if (process.platform === 'win32') {
    candidates.push('python', 'py');
  } else {
    candidates.push('python3.11', 'python3.12', 'python3', 'python');
  }

  for (const cmd of candidates) {
    const result = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (result.status === 0) {
      return cmd;
    }
  }

  const fallback = process.platform === 'win32' ? 'python' : 'python3';
  warn(`Preferred Python not found; falling back to ${fallback}`, prefix);
  return fallback;
}

function getBundledPythonHome() {
  const appRoot = getAppDirectory();
  const runtimeToolsRoot = getRuntimeToolsRoot();
  const candidates = [
    runtimeToolsRoot ? path.join(runtimeToolsRoot, 'python-standalone', 'python') : null,
    // Packaged app extraResources root
    process.resourcesPath ? path.join(process.resourcesPath, 'python-standalone', 'python') : null,
    // Dev source layout (scripts from packages/desktop-app/scripts)
    path.join(appRoot, 'resources', 'python-standalone', 'python'),
    // Dev transpiled layout (scripts from dist-electron/desktop-app/scripts)
    path.resolve(appRoot, '..', '..', 'resources', 'python-standalone', 'python'),
    path.resolve(appRoot, '..', '..', '..', 'resources', 'python-standalone', 'python'),
    // Legacy/direct symlink location kept for compatibility
    path.join(appRoot, 'python-standalone', 'python'),
    path.resolve(appRoot, '..', 'python-standalone', 'python'),
    // Workspace fallback
    path.resolve(
      process.cwd(),
      'packages',
      'desktop-app',
      'resources',
      'python-standalone',
      'python'
    ),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getBundledPythonExec() {
  const pythonHome = bundledPythonHome;
  if (!pythonHome) {
    return null;
  }
  if (process.platform === 'win32') {
    const winExec = path.join(pythonHome, 'python.exe');
    return fs.existsSync(winExec) ? winExec : null;
  }
  const unixExec = path.join(pythonHome, 'bin', 'python3.11');
  return fs.existsSync(unixExec) ? unixExec : null;
}

function getPythonEnv(options = {}) {
  const pythonExec = options.pythonExec ? path.resolve(String(options.pythonExec)) : null;
  const bundledPythonExec = getBundledPythonExec();
  if (!bundledPythonHome || !pythonExec || !bundledPythonExec) {
    return { ...process.env };
  }

  // Accept venv python executables as well as the bundled interpreter itself.
  const bundledExecResolved = path.resolve(bundledPythonExec);
  const inVisionVenv = pythonExec.startsWith(path.resolve(venvDir) + path.sep);

  if (pythonExec !== bundledExecResolved && !inVisionVenv) {
    return { ...process.env };
  }
  return {
    ...process.env,
    PYTHONHOME: bundledPythonHome,
  };
}

function spawnAsync(command, args, options = {}, prefix) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.on('close', code => {
      resolve(code === 0);
    });
    child.on('error', err => {
      warn(`Command failed: ${command} ${args.join(' ')} (${err.message})`, prefix);
      resolve(false);
    });
  });
}

async function ensureVenv(prefix) {
  if (fs.existsSync(venvDir)) {
    const venvPython = getVenvPython();
    if (!fs.existsSync(venvPython)) {
      // A partially-created venv can happen if a prior install was interrupted.
      // Treat it as corrupted and recreate, otherwise pnpm postinstall becomes permanently broken.
      warn(`Vision venv exists but python is missing at ${venvPython}; recreating venv`, prefix);
      try {
        fs.rmSync(venvDir, { recursive: true, force: true });
      } catch {
        // ignore; we'll try to create anyway and let failures be handled below.
      }
    } else {
      log(`Virtual environment already exists at ${venvDir}`, prefix);
      return ensurePip(prefix);
    }
  }

  const pythonExec = resolvePythonExec(prefix);
  if (!pythonExec) {
    warn('Cannot create vision virtual environment without bundled Python.', prefix);
    return false;
  }
  log(`Creating virtual environment at ${venvDir} (python=${pythonExec})`, prefix);
  fs.mkdirSync(path.dirname(venvDir), { recursive: true });

  const created = await spawnAsync(
    pythonExec,
    ['-m', 'venv', venvDir],
    { env: getPythonEnv({ pythonExec }) },
    prefix
  );
  if (!created) {
    warn('Failed to create virtual environment', prefix);
    return false;
  }

  log('Virtual environment created successfully', prefix);
  return ensurePip(prefix);
}

async function ensurePip(prefix) {
  const venvPython = getVenvPython();
  if (!fs.existsSync(venvPython)) {
    warn(`Vision Python interpreter missing at ${venvPython}`, prefix);
    return false;
  }

  const pipBootstrapped = await spawnAsync(
    venvPython,
    ['-m', 'ensurepip', '--upgrade'],
    { env: getPythonEnv({ pythonExec: venvPython }) },
    prefix
  );
  if (!pipBootstrapped) {
    warn('Failed to bootstrap pip inside the vision virtual environment', prefix);
    return false;
  }

  const pipUpgraded = await spawnAsync(
    venvPython,
    ['-m', 'pip', 'install', '--upgrade', 'pip'],
    { env: getPythonEnv({ pythonExec: venvPython }) },
    prefix
  );
  if (!pipUpgraded) {
    warn('Failed to upgrade pip inside the vision virtual environment', prefix);
    return false;
  }

  return true;
}

function getVenvPython() {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const exe = process.platform === 'win32' ? 'python.exe' : 'python';
  return path.join(venvDir, binDir, exe);
}

async function installPythonDeps(prefix) {
  if (!fs.existsSync(requirementsPath)) {
    warn(`requirements.txt missing at ${requirementsPath}, skipping pip install`, prefix);
    return false;
  }

  if (!(await ensureVenv(prefix))) {
    warn('Cannot install dependencies without virtual environment', prefix);
    return false;
  }

  const venvPython = getVenvPython();
  if (!fs.existsSync(venvPython)) {
    warn(`Vision Python interpreter missing at ${venvPython}`, prefix);
    return false;
  }
  log(
    `Installing detector requirements via ${venvPython} -m pip install -r ${requirementsPath}`,
    prefix
  );
  const depsInstalled = await spawnAsync(
    venvPython,
    ['-m', 'pip', 'install', '-r', requirementsPath],
    { cwd: ROOT, env: getPythonEnv({ pythonExec: venvPython }) },
    prefix
  );
  if (!depsInstalled) {
    warn(
      'pip install for vision dependencies failed; detector will fall back to placeholders.',
      prefix
    );
    return false;
  }
  log('Vision dependencies installed successfully', prefix);

  const torchPackages = process.env.AGLIT_VISION_TORCH_PACKAGES;
  const torchIndexUrl = process.env.AGLIT_VISION_TORCH_INDEX_URL;
  if (torchPackages || torchIndexUrl) {
    const packages = torchPackages
      ? torchPackages
          .split(',')
          .map(p => p.trim())
          .filter(Boolean)
      : ['torch', 'torchvision', 'torchaudio'];
    const args = ['-m', 'pip', 'install', ...packages];
    if (torchIndexUrl) {
      args.push('--index-url', torchIndexUrl);
    }
    log(
      `Installing Torch packages for GPU: ${packages.join(' ')}${torchIndexUrl ? ` (index ${torchIndexUrl})` : ''}`,
      prefix
    );
    const torchInstalled = await spawnAsync(
      venvPython,
      args,
      { cwd: ROOT, env: getPythonEnv({ pythonExec: venvPython }) },
      prefix
    );
    if (!torchInstalled) {
      warn('Failed to install GPU torch packages; OCR will fall back to CPU.', prefix);
    }
  }

  return true;
}

function isUsableModel(modelPath) {
  try {
    const stats = fs.statSync(modelPath);
    return stats.isFile() && stats.size > 1024;
  } catch {
    return false;
  }
}

function isUsableAsset(assetPath, minBytes = 128) {
  try {
    const stats = fs.statSync(assetPath);
    return stats.isFile() && stats.size > minBytes;
  } catch {
    return false;
  }
}

function requiresImageAssetsForReadiness() {
  return String(process.env.AGLIT_VISION_REQUIRE_IMAGE_ASSETS || '').trim() === '1';
}

function downloadFileWithRedirect(url, destination, prefix, depth = 0) {
  return new Promise(resolve => {
    const request = https.get(url, response => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (depth >= MAX_REDIRECTS) {
          warn(`Model download exceeded redirect limit (${MAX_REDIRECTS}).`, prefix);
          return resolve(false);
        }
        const redirectUrl = new URL(response.headers.location, url).toString();
        return downloadFileWithRedirect(redirectUrl, destination, prefix, depth + 1).then(resolve);
      }

      if (status >= 400) {
        warn(`Model download failed (status ${status}). Detector may fallback.`, prefix);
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
              warn(`Failed to finalize model download: ${err.message}`, prefix);
              return resolve(false);
            }
            resolve(true);
          });
        });
      });
      response.on('error', err => {
        warn(`Model download stream error: ${err.message}`, prefix);
        file.close(() => fs.unlink(tempPath, () => resolve(false)));
      });
    });

    request.on('error', err => {
      warn(`Model download error: ${err.message}`, prefix);
      resolve(false);
    });
  });
}

async function downloadModelIfNeeded(prefix) {
  const modelPath = process.env.AGLIT_VISION_MODEL || defaultModelPath;
  if (isUsableModel(modelPath)) {
    log(`Model already present at ${modelPath}`, prefix);
    return true;
  }

  const targetDir = modelPath === defaultModelPath ? venvModelsDir : path.dirname(modelPath);
  fs.mkdirSync(targetDir, { recursive: true });

  const downloadUrl = process.env.AGLIT_VISION_MODEL_URL || defaultModelUrl;
  if (!downloadUrl) {
    warn(
      'No vision model URL configured. Set AGLIT_VISION_MODEL_URL or runtime asset base variables.',
      prefix
    );
    return false;
  }
  log(`Downloading YOLO model from ${downloadUrl}`, prefix);

  const success = await downloadFileWithRedirect(downloadUrl, modelPath, prefix);
  if (!success || !isUsableModel(modelPath)) {
    warn('Model download failed or produced an invalid file. Detector may fallback.', prefix);
    return false;
  }
  log(`Model stored at ${modelPath}`, prefix);
  return true;
}

async function downloadImageAssetsIfNeeded(prefix) {
  const modelPath = process.env.AGLIT_VISION_IMAGE_MODEL || defaultImageModelPath;
  const labelsPath = process.env.AGLIT_VISION_IMAGE_LABELS || defaultImageLabelsPath;
  let ok = true;

  if (!isUsableModel(modelPath)) {
    const targetDir = modelPath === defaultImageModelPath ? venvModelsDir : path.dirname(modelPath);
    fs.mkdirSync(targetDir, { recursive: true });
    const imageModelUrl = process.env.AGLIT_VISION_IMAGE_MODEL_URL || defaultImageModelUrl;
    if (!imageModelUrl) {
      warn(
        'No image model URL configured. Set AGLIT_VISION_IMAGE_MODEL_URL or runtime asset base variables.',
        prefix
      );
      ok = false;
    } else {
      log(`Downloading image classifier model from ${imageModelUrl}`, prefix);
      const downloaded = await downloadFileWithRedirect(imageModelUrl, modelPath, prefix);
      if (!downloaded || !isUsableModel(modelPath)) {
        warn('Image classifier model download failed; image analysis may be unavailable.', prefix);
        ok = false;
      } else {
        log(`Image model stored at ${modelPath}`, prefix);
      }
    }
  }

  if (!isUsableAsset(labelsPath)) {
    const targetDir =
      labelsPath === defaultImageLabelsPath ? venvModelsDir : path.dirname(labelsPath);
    fs.mkdirSync(targetDir, { recursive: true });
    const labelsUrl = process.env.AGLIT_VISION_IMAGE_LABELS_URL || defaultImageLabelsUrl;
    if (!labelsUrl) {
      warn(
        'No ImageNet labels URL configured. Set AGLIT_VISION_IMAGE_LABELS_URL or runtime asset base variables.',
        prefix
      );
      ok = false;
    } else {
      log(`Downloading ImageNet labels from ${labelsUrl}`, prefix);
      const downloaded = await downloadFileWithRedirect(labelsUrl, labelsPath, prefix);
      if (!downloaded || !isUsableAsset(labelsPath)) {
        warn('Image labels download failed; image analysis labels may be unavailable.', prefix);
        ok = false;
      } else {
        log(`Image labels stored at ${labelsPath}`, prefix);
      }
    }
  }

  return ok;
}

async function ensureVisionRuntime(options = {}) {
  const prefix = options.logPrefix || '[setup-vision-assets]';
  log(`Using vision resources at ${visionDir}`, prefix);
  try {
    const depsInstalled = await installPythonDeps(prefix);
    if (!depsInstalled) {
      return false;
    }
    const modelResult = await downloadModelIfNeeded(prefix);
    const imageAssetsResult = await downloadImageAssetsIfNeeded(prefix);
    if (imageAssetsResult === false) {
      if (requiresImageAssetsForReadiness()) {
        warn(
          'Image analysis assets are required (AGLIT_VISION_REQUIRE_IMAGE_ASSETS=1) but unavailable.',
          prefix
        );
        return false;
      }
      warn('Image analysis assets unavailable; continuing with OCR/detector runtime only.', prefix);
    }
    return modelResult !== false;
  } catch (error) {
    warn(
      `Vision setup encountered an error: ${error instanceof Error ? error.message : error}`,
      prefix
    );
    return false;
  }
}

module.exports = { ensureVisionRuntime };

if (require.main === module) {
  ensureVisionRuntime()
    .then(success => {
      if (success) {
        process.exit(0);
        return;
      }
      // Vision is an optional feature; failing postinstall blocks unrelated dev work.
      // Set AGLIT_VISION_SETUP_STRICT=1 to make this fatal (e.g. in CI).
      const strict = String(process.env.AGLIT_VISION_SETUP_STRICT || '').trim() === '1';
      if (strict) {
        process.exit(1);
        return;
      }
      warn('Vision setup did not complete successfully; continuing anyway.');
      process.exit(0);
    })
    .catch(error => {
      console.error('[setup-vision-assets] Fatal error:', error);
      const strict = String(process.env.AGLIT_VISION_SETUP_STRICT || '').trim() === '1';
      process.exit(strict ? 1 : 0);
    });
}
