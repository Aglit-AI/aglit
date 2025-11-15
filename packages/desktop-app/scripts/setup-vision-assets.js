#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.resolve(__dirname, '..');
const visionDir = path.join(ROOT, 'resources', 'vision');
const requirementsPath = path.join(visionDir, 'requirements.txt');
const modelsDir = path.join(visionDir, 'models');
const defaultModelName = 'yolov8n.pt';
const defaultModelPath = path.join(modelsDir, defaultModelName);
const defaultModelUrl =
  process.env.AGLIT_VISION_MODEL_URL ||
  'https://github.com/ultralytics/assets/releases/download/v0.0.0/yolov8n.pt';

function log(msg) {
  console.log(`[setup-vision-assets] ${msg}`);
}

function warn(msg) {
  console.warn(`[setup-vision-assets] ${msg}`);
}

function installPythonDeps() {
  if (!fs.existsSync(requirementsPath)) {
    warn(`requirements.txt missing at ${requirementsPath}, skipping pip install`);
    return;
  }

  const pythonExec = process.env.AGLIT_VISION_PYTHON || 'python3';
  log(`Installing detector requirements via ${pythonExec} -m pip install -r ${requirementsPath}`);
  const result = spawnSync(pythonExec, ['-m', 'pip', 'install', '-r', requirementsPath], {
    stdio: 'inherit',
    cwd: ROOT,
  });
  if (result.status !== 0) {
    warn('pip install for vision dependencies failed; detector will fall back to placeholders.');
  }
}

function downloadModelIfNeeded() {
  const modelPath = process.env.AGLIT_VISION_MODEL || defaultModelPath;
  if (fs.existsSync(modelPath)) {
    log(`Model already present at ${modelPath}`);
    return;
  }

  if (modelPath === defaultModelPath) {
    fs.mkdirSync(modelsDir, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(modelPath), { recursive: true });
  }

  const downloadUrl = process.env.AGLIT_VISION_MODEL_URL || defaultModelUrl;
  log(`Downloading YOLO model from ${downloadUrl}`);

  const tempPath = `${modelPath}.download`;
  const file = fs.createWriteStream(tempPath);

  return new Promise(resolve => {
    https
      .get(downloadUrl, response => {
        if (response.statusCode && response.statusCode >= 400) {
          warn(`Model download failed (status ${response.statusCode}). Detector may fallback.`);
          file.close(() => fs.unlink(tempPath, () => resolve()));
          return;
        }

        response.pipe(file);
        file.on('finish', () => {
          file.close(() => {
            fs.rename(tempPath, modelPath, err => {
              if (err) {
                warn(`Failed to finalize model download: ${err.message}`);
                resolve();
                return;
              }
              log(`Model stored at ${modelPath}`);
              resolve();
            });
          });
        });
      })
      .on('error', err => {
        warn(`Model download error: ${err.message}`);
        file.close(() => fs.unlink(tempPath, () => resolve()));
      });
  });
}

(async () => {
  try {
    installPythonDeps();
    await downloadModelIfNeeded();
  } catch (error) {
    warn(`Vision setup encountered an error: ${error.message}`);
  }
})();
