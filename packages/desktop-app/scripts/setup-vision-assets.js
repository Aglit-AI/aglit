#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');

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
const venvDir = path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'vision');

function log(msg, prefix = '[setup-vision-assets]') {
  console.log(`${prefix} ${msg}`);
}

function warn(msg, prefix = '[setup-vision-assets]') {
  console.warn(`${prefix} ${msg}`);
}

function ensureVenv(prefix) {
  if (fs.existsSync(venvDir)) {
    log(`Virtual environment already exists at ${venvDir}`, prefix);
    return ensurePip(prefix);
  }

  const pythonExec = process.env.AGLIT_VISION_PYTHON || 'python3';
  log(`Creating virtual environment at ${venvDir}`, prefix);
  fs.mkdirSync(path.dirname(venvDir), { recursive: true });

  const result = spawnSync(pythonExec, ['-m', 'venv', venvDir], {
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    warn('Failed to create virtual environment', prefix);
    return false;
  }

  log('Virtual environment created successfully', prefix);
  return ensurePip(prefix);
}

function ensurePip(prefix) {
  const venvPython = getVenvPython();
  if (!fs.existsSync(venvPython)) {
    warn(`Vision Python interpreter missing at ${venvPython}`, prefix);
    return false;
  }

  const ensurePipResult = spawnSync(venvPython, ['-m', 'ensurepip', '--upgrade'], {
    stdio: 'inherit',
  });
  if (ensurePipResult.status !== 0) {
    warn('Failed to bootstrap pip inside the vision virtual environment', prefix);
    return false;
  }

  const upgradeResult = spawnSync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], {
    stdio: 'inherit',
  });
  if (upgradeResult.status !== 0) {
    warn('Failed to upgrade pip inside the vision virtual environment', prefix);
    return false;
  }

  return true;
}

function getVenvPython() {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  return path.join(venvDir, binDir, 'python');
}

function installPythonDeps(prefix) {
  if (!fs.existsSync(requirementsPath)) {
    warn(`requirements.txt missing at ${requirementsPath}, skipping pip install`, prefix);
    return false;
  }

  if (!ensureVenv(prefix)) {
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
  const result = spawnSync(venvPython, ['-m', 'pip', 'install', '-r', requirementsPath], {
    stdio: 'inherit',
    cwd: ROOT,
  });
  if (result.status !== 0) {
    warn('pip install for vision dependencies failed; detector will fall back to placeholders.', prefix);
    return false;
  }
  log('Vision dependencies installed successfully', prefix);
  return true;
}

function downloadModelIfNeeded(prefix) {
  const modelPath = process.env.AGLIT_VISION_MODEL || defaultModelPath;
  if (fs.existsSync(modelPath)) {
    log(`Model already present at ${modelPath}`, prefix);
    return Promise.resolve(true);
  }

  if (modelPath === defaultModelPath) {
    fs.mkdirSync(modelsDir, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(modelPath), { recursive: true });
  }

  const downloadUrl = process.env.AGLIT_VISION_MODEL_URL || defaultModelUrl;
  log(`Downloading YOLO model from ${downloadUrl}`, prefix);

  const tempPath = `${modelPath}.download`;
  const file = fs.createWriteStream(tempPath);

  return new Promise(resolve => {
    https
      .get(downloadUrl, response => {
        if (response.statusCode && response.statusCode >= 400) {
          warn(`Model download failed (status ${response.statusCode}). Detector may fallback.`, prefix);
          file.close(() => fs.unlink(tempPath, () => resolve(false)));
          return;
        }

        response.pipe(file);
        file.on('finish', () => {
          file.close(() => {
            fs.rename(tempPath, modelPath, err => {
              if (err) {
                warn(`Failed to finalize model download: ${err.message}`, prefix);
                resolve(false);
                return;
              }
              log(`Model stored at ${modelPath}`, prefix);
              resolve(true);
            });
          });
        });
      })
      .on('error', err => {
        warn(`Model download error: ${err.message}`, prefix);
        file.close(() => fs.unlink(tempPath, () => resolve(false)));
      });
  });
}

async function ensureVisionRuntime(options = {}) {
  const prefix = options.logPrefix || '[setup-vision-assets]';
  log(`Using vision resources at ${visionDir}`, prefix);
  try {
    const depsInstalled = installPythonDeps(prefix);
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
