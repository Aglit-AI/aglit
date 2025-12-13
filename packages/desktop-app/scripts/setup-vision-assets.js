#!/usr/bin/env node
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');

/**
 * Get user data path with tilde expansion support.
 * Uses AGLIT_USER_DATA_PATH env var if set, otherwise defaults to ~/.aglit-ai
 */
function getUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/')
      ? path.join(os.homedir(), override.slice(2))
      : override;
  }
  return path.join(os.homedir(), '.aglit-ai');
}

const ROOT = path.resolve(__dirname, '..');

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
        modelsDir: path.join(dir, 'models'),
        defaultModelPath: path.join(dir, 'models', 'yolov8n.pt'),
      };
    }
  }
  const fallback = candidates[0];
  return {
    visionDir: fallback,
    requirementsPath: path.join(fallback, 'requirements.txt'),
    modelsDir: path.join(fallback, 'models'),
    defaultModelPath: path.join(fallback, 'models', 'yolov8n.pt'),
  };
}

const { visionDir, requirementsPath, modelsDir, defaultModelPath } = resolveVisionPaths();
const defaultModelName = 'yolov8n.pt';
const defaultModelUrl =
  process.env.AGLIT_VISION_MODEL_URL ||
  'https://github.com/ultralytics/assets/releases/download/v0.0.0/yolov8n.pt';
const venvDir = path.join(getUserDataPath(), 'python-venvs', 'vision');
const MAX_REDIRECTS = 5;

function log(msg, prefix = '[setup-vision-assets]') {
  console.log(`${prefix} ${msg}`);
}

function warn(msg, prefix = '[setup-vision-assets]') {
  console.warn(`${prefix} ${msg}`);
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
    log(`Virtual environment already exists at ${venvDir}`, prefix);
    return ensurePip(prefix);
  }

  const pythonExec = process.env.AGLIT_VISION_PYTHON || 'python3';
  log(`Creating virtual environment at ${venvDir}`, prefix);
  fs.mkdirSync(path.dirname(venvDir), { recursive: true });

  const created = await spawnAsync(pythonExec, ['-m', 'venv', venvDir], {}, prefix);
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

  const pipBootstrapped = await spawnAsync(venvPython, ['-m', 'ensurepip', '--upgrade'], {}, prefix);
  if (!pipBootstrapped) {
    warn('Failed to bootstrap pip inside the vision virtual environment', prefix);
    return false;
  }

  const pipUpgraded = await spawnAsync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], {}, prefix);
  if (!pipUpgraded) {
    warn('Failed to upgrade pip inside the vision virtual environment', prefix);
    return false;
  }

  return true;
}

function getVenvPython() {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  return path.join(venvDir, binDir, 'python');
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
    { cwd: ROOT },
    prefix
  );
  if (!depsInstalled) {
    warn('pip install for vision dependencies failed; detector will fall back to placeholders.', prefix);
    return false;
  }
  log('Vision dependencies installed successfully', prefix);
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

  const targetDir = modelPath === defaultModelPath ? modelsDir : path.dirname(modelPath);
  fs.mkdirSync(targetDir, { recursive: true });

  const downloadUrl = process.env.AGLIT_VISION_MODEL_URL || defaultModelUrl;
  log(`Downloading YOLO model from ${downloadUrl}`, prefix);

  const success = await downloadFileWithRedirect(downloadUrl, modelPath, prefix);
  if (!success || !isUsableModel(modelPath)) {
    warn('Model download failed or produced an invalid file. Detector may fallback.', prefix);
    return false;
  }
  log(`Model stored at ${modelPath}`, prefix);
  return true;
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
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[setup-vision-assets] Fatal error:', error);
      process.exit(1);
    });
}
