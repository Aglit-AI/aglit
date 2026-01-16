import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

type EnsureVisionRuntimeFn = (options?: Record<string, unknown>) => Promise<boolean>;

const MODEL_CANDIDATES = ['yolov8n.pt', 'deki-yolo.pt'];

let ensurePromise: Promise<boolean> | null = null;
let ensureFn: EnsureVisionRuntimeFn | null = null;
let cachedScriptPath: string | null = null;
let runtimeReady = false;

function getVenvPythonPath(): string {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  return path.join(
    PathManager.getAppInstallationPath(),
    'python-venvs',
    'vision',
    binDir,
    'python'
  );
}

function isUsableModel(modelPath: string): boolean {
  try {
    const stats = fs.statSync(modelPath);
    // Follow symlinks - check realpath size
    const realStats = fs.statSync(fs.realpathSync(modelPath));
    return realStats.isFile() && realStats.size > 1024;
  } catch {
    return false;
  }
}

function hasModel(): boolean {
  // Check venv models dir first (preferred location)
  const venvModelsDir = path.join(
    PathManager.getAppInstallationPath(),
    'python-venvs',
    'vision',
    'models'
  );
  if (MODEL_CANDIDATES.some(fileName => isUsableModel(path.join(venvModelsDir, fileName)))) {
    return true;
  }

  // Also check resources/vision/models for dev mode
  try {
    const resourcesModelsDir = PathManager.getDesktopResourcesPath('vision', 'models');
    if (MODEL_CANDIDATES.some(fileName => isUsableModel(path.join(resourcesModelsDir, fileName)))) {
      return true;
    }
  } catch {
    // getDesktopResourcesPath may throw in some environments
  }

  return false;
}

export function isVisionRuntimeReady(): boolean {
  if (runtimeReady) {
    return true;
  }
  const pythonExists = fs.existsSync(getVenvPythonPath());
  runtimeReady = pythonExists && hasModel();
  return runtimeReady;
}

function resolveInstallerPath(): string | null {
  if (cachedScriptPath && fs.existsSync(cachedScriptPath)) {
    return cachedScriptPath;
  }

  const relatives = [
    ['packages', 'desktop-app', 'scripts', 'setup-vision-assets.js'],
    ['scripts', 'setup-vision-assets.js'],
    ['dist-electron', 'desktop-app', 'scripts', 'setup-vision-assets.js'],
    ['app.asar.unpacked', 'dist-electron', 'desktop-app', 'scripts', 'setup-vision-assets.js'],
  ];

  const candidates = PathManager.getBundledResourceCandidates(relatives);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedScriptPath = candidate;
      return candidate;
    }
  }

  return null;
}

function resolveInstaller(): EnsureVisionRuntimeFn | null {
  if (ensureFn) {
    return ensureFn;
  }
  const scriptPath = resolveInstallerPath();
  if (!scriptPath) {
    console.warn(
      '[VisionRuntime] setup-vision-assets.js not found; cannot install Screen Vision dependencies.'
    );
    return null;
  }
  try {
    const moduleExports = require(scriptPath) as {
      ensureVisionRuntime?: EnsureVisionRuntimeFn;
    };
    if (typeof moduleExports.ensureVisionRuntime === 'function') {
      ensureFn = moduleExports.ensureVisionRuntime;
      return ensureFn;
    }
    console.warn('[VisionRuntime] ensureVisionRuntime export missing in setup-vision-assets.js');
    return null;
  } catch (error) {
    console.warn('[VisionRuntime] Failed to load setup-vision-assets.js:', error);
    return null;
  }
}

type EnsureOptions = {
  logPrefix?: string;
  reason?: string;
  force?: boolean;
};

export async function ensureVisionRuntimeInstall(options: EnsureOptions = {}): Promise<boolean> {
  if (!options.force && isVisionRuntimeReady()) {
    return true;
  }

  const installer = resolveInstaller();
  if (!installer) {
    return false;
  }

  if (!ensurePromise) {
    const label = options.reason ?? 'runtime';
    const logPrefix = options.logPrefix ?? `[Vision:${label}]`;
    console.log(`${logPrefix} Ensuring Screen Vision dependencies...`);
    ensurePromise = installer({ logPrefix })
      .then(success => {
        if (success && isVisionRuntimeReady()) {
          console.log(`${logPrefix} Screen Vision dependencies ready`);
          runtimeReady = true;
        } else if (!success) {
          console.warn(`${logPrefix} Screen Vision dependency installation reported failure`);
        }
        return success;
      })
      .catch(error => {
        console.warn(`${logPrefix} Screen Vision dependency installation failed:`, error);
        return false;
      })
      .finally(() => {
        ensurePromise = null;
      });
  }

  return ensurePromise;
}

export function ensureVisionRuntimeInBackground(reason: string): void {
  if (isVisionRuntimeReady()) {
    return;
  }
  ensureVisionRuntimeInstall({ reason }).catch(error => {
    console.warn(`[Vision:${reason}] Background Screen Vision install failed:`, error);
  });
}
