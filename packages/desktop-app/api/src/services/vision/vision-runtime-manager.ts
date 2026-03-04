import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../utils/path-manager';

type EnsureVisionRuntimeFn = (options?: Record<string, unknown>) => Promise<boolean>;

const MODEL_CANDIDATES = ['yolov8n.pt', 'deki-yolo.pt'];
const IMAGE_MODEL_CANDIDATES = ['mobilenetv2-7.onnx'];
const IMAGE_LABEL_CANDIDATES = ['imagenet-simple-labels.json', 'imagenet-simple-labels.txt'];

let ensurePromise: Promise<boolean> | null = null;
let ensureFn: EnsureVisionRuntimeFn | null = null;
let cachedScriptPath: string | null = null;
let runtimeReady = false;

function getVenvPythonPath(): string {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonExecutable = process.platform === 'win32' ? 'python.exe' : 'python';
  return path.join(PathManager.getPythonVenvsPath(), 'vision', binDir, pythonExecutable);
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

function isUsableAsset(assetPath: string, minBytes = 128): boolean {
  try {
    const stats = fs.statSync(assetPath);
    const realStats = fs.statSync(fs.realpathSync(assetPath));
    return realStats.isFile() && realStats.size > minBytes;
  } catch {
    return false;
  }
}

function isImageAnalysisEnabled(): boolean {
  const raw = process.env.AGLIT_VISION_IMAGE_ANALYSIS;
  if (raw && ['0', 'false', 'no', 'off'].includes(raw.trim().toLowerCase())) {
    return false;
  }
  const backend = (process.env.AGLIT_VISION_IMAGE_BACKEND || '').trim().toLowerCase();
  if (!backend) {
    return true;
  }
  if (['0', 'false', 'no', 'off', 'none'].includes(backend)) {
    return false;
  }
  return true;
}

function needsImageAssets(): boolean {
  if (!isImageAnalysisEnabled()) {
    return false;
  }
  const backend = (process.env.AGLIT_VISION_IMAGE_BACKEND || '').trim().toLowerCase();
  if (backend === 'mlx') {
    return false;
  }
  return true;
}

function hasModel(): boolean {
  // Check venv models dir first (preferred location)
  const venvModelsDir = path.join(PathManager.getPythonVenvsPath(), 'vision', 'models');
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

function hasImageModel(): boolean {
  const override = process.env.AGLIT_VISION_IMAGE_MODEL;
  if (override) {
    return isUsableModel(override);
  }

  const venvModelsDir = path.join(PathManager.getPythonVenvsPath(), 'vision', 'models');
  if (IMAGE_MODEL_CANDIDATES.some(fileName => isUsableModel(path.join(venvModelsDir, fileName)))) {
    return true;
  }

  try {
    const resourcesModelsDir = PathManager.getDesktopResourcesPath('vision', 'models');
    if (
      IMAGE_MODEL_CANDIDATES.some(fileName =>
        isUsableModel(path.join(resourcesModelsDir, fileName))
      )
    ) {
      return true;
    }
  } catch {
    // getDesktopResourcesPath may throw in some environments
  }

  return false;
}

function hasImageLabels(): boolean {
  const override = process.env.AGLIT_VISION_IMAGE_LABELS;
  if (override) {
    return isUsableAsset(override);
  }

  const venvModelsDir = path.join(PathManager.getPythonVenvsPath(), 'vision', 'models');
  if (IMAGE_LABEL_CANDIDATES.some(fileName => isUsableAsset(path.join(venvModelsDir, fileName)))) {
    return true;
  }

  try {
    const resourcesModelsDir = PathManager.getDesktopResourcesPath('vision', 'models');
    if (
      IMAGE_LABEL_CANDIDATES.some(fileName =>
        isUsableAsset(path.join(resourcesModelsDir, fileName))
      )
    ) {
      return true;
    }
  } catch {
    // getDesktopResourcesPath may throw in some environments
  }

  return false;
}

function requiresImageAssetsForReadiness(): boolean {
  return String(process.env.AGLIT_VISION_REQUIRE_IMAGE_ASSETS || '').trim() === '1';
}

export function isVisionRuntimeReady(): boolean {
  if (runtimeReady) {
    return true;
  }
  const pythonExists = fs.existsSync(getVenvPythonPath());
  const coreReady = pythonExists && hasModel();
  const imageReady = !needsImageAssets() || (hasImageModel() && hasImageLabels());
  runtimeReady = coreReady && (!requiresImageAssetsForReadiness() || imageReady);
  return runtimeReady;
}

function resolveInstallerPath(): string | null {
  if (cachedScriptPath && fs.existsSync(cachedScriptPath)) {
    return cachedScriptPath;
  }

  const scriptName = 'setup-vision-assets.js';
  const candidates = new Set<string>();

  const runtimeScript = PathManager.getRuntimeScriptPath(scriptName);
  if (runtimeScript) {
    candidates.add(runtimeScript);
  }

  for (const runtimeCandidate of PathManager.getRuntimeScriptCandidates(scriptName)) {
    candidates.add(runtimeCandidate);
  }

  try {
    const appInstallPath = PathManager.getAppInstallationPath();
    candidates.add(path.join(appInstallPath, 'scripts', scriptName));
  } catch {
    // Ignore app path lookup failures and continue probing other candidates.
  }

  const workspaceRoot = PathManager.findWorkspaceRoot();
  if (workspaceRoot) {
    candidates.add(path.join(workspaceRoot, 'packages', 'desktop-app', 'scripts', scriptName));
  }

  candidates.add(path.resolve(process.cwd(), 'packages', 'desktop-app', 'scripts', scriptName));

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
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
