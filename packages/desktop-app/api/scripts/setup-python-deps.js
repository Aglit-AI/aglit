#!/usr/bin/env node
/**
 * Setup script to pre-install Python dependencies for Apple tools and TTS
 * Run this during build or installation to bundle Python environments
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Get the Electron app directory where Python venvs should be installed.
 * In development: packages/desktop-app/python-venvs/<platform>/
 * In production: Inside the app bundle resources
 */
function getAppDirectory() {
  // This script is at packages/desktop-app/api/scripts/setup-python-deps.js
  // Go up 2 levels to get to packages/desktop-app/
  return path.resolve(__dirname, '..', '..');
}

const PLATFORM_SEGMENT = process.platform;
const VENV_BASE = path.join(getAppDirectory(), 'python-venvs', PLATFORM_SEGMENT);
const LEGACY_VENV_BASE = path.join(getAppDirectory(), 'python-venvs');
const STATUS_DIR = path.join(getAppDirectory(), 'status');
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
  if (runtimeOverride) {
    return runtimeOverride.trim();
  }

  const releaseOverride =
    (process.platform === 'darwin' && process.env.AGLIT_RELEASE_REPO_MAC) ||
    (process.platform === 'win32' && process.env.AGLIT_RELEASE_REPO_WIN) ||
    (process.platform === 'linux' && process.env.AGLIT_RELEASE_REPO_LINUX) ||
    process.env.AGLIT_RELEASE_REPO;
  if (releaseOverride) {
    return releaseOverride.trim();
  }

  const configured = getRuntimeAssetConfig().repo;
  if (configured) {
    return configured;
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
  const configured = configuredRuntimeAssets.tag || configuredRuntimeAssets.version;
  if (configured) {
    return configured;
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
    process.env.AGLIT_RUNTIME_ASSETS_URL ||
    process.env.AGLIT_VENV_ASSET_BASE_URL;
  if (override && override.trim()) {
    return override.trim().replace(/\/+$/, '');
  }

  const repo = resolveRuntimeAssetRepo();
  const tag = resolveRuntimeAssetTag();
  if (!repo || !tag) {
    return null;
  }
  return `https://github.com/${repo}/releases/download/${tag}`;
}

function allowLegacyVenvs() {
  const flag = process.env.AGLIT_ALLOW_LEGACY_VENVS;
  return flag === '1' || flag === 'true';
}

function writeStatusMarker(name) {
  try {
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(STATUS_DIR, `${name}-installed.json`),
      JSON.stringify({ installedAt: new Date().toISOString() }),
      'utf8'
    );
  } catch (error) {
    console.warn(
      `⚠️  Failed to write status marker for ${name}: ${error instanceof Error ? error.message : error}`
    );
  }
}

function getVenvPythonPath(venvDir) {
  const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonBin = process.platform === 'win32' ? 'python.exe' : 'python3';
  return path.join(venvDir, binDir, pythonBin);
}

const ENV_ALIASES = {
  kokoro: 'kokoro-tts',
};

function resolveEnvName(name) {
  return ENV_ALIASES[name] || name;
}

function maybeMigrateLegacyEnv(name) {
  if (!allowLegacyVenvs()) {
    return;
  }
  const legacyDir = path.join(LEGACY_VENV_BASE, name);
  const targetDir = path.join(VENV_BASE, name);
  if (!fs.existsSync(legacyDir) || fs.existsSync(targetDir)) {
    return;
  }
  const legacyPython = getVenvPythonPath(legacyDir);
  if (!fs.existsSync(legacyPython)) {
    console.warn(
      `⚠️  Legacy ${name} venv exists but is not compatible with ${PLATFORM_SEGMENT}; ` +
        `recreate it under ${VENV_BASE}.`
    );
    return;
  }
  fs.mkdirSync(VENV_BASE, { recursive: true });
  fs.renameSync(legacyDir, targetDir);
  console.log(`🔁 Moved legacy ${name} venv to ${targetDir}`);
}

const ENVIRONMENTS = [
  {
    name: 'whisper',
    platforms: ['darwin', 'win32', 'linux'],
    packagesByPlatform: {
      darwin: ['mlx-whisper'],
      win32: [
        'faster-whisper',
        'ctranslate2<4.7',
        'openai-whisper',
        'torch',
        'numpy',
        'scipy',
        'tqdm',
        'colorama>=0.4.6',
      ],
      linux: [
        '--index-url',
        'https://download.pytorch.org/whl/cpu',
        '--extra-index-url',
        'https://pypi.org/simple',
        'faster-whisper',
        'openai-whisper',
        'torch==2.12.0+cpu',
        'numpy',
        'scipy',
        'tqdm',
      ],
    },
    testImportByPlatform: {
      darwin: 'import mlx_whisper',
      win32: 'import colorama, tqdm, whisper, faster_whisper; assert hasattr(colorama, "init")',
      linux: 'import whisper; import faster_whisper',
    },
    description: 'Speech-to-text with Whisper (MLX on macOS, OpenAI Whisper elsewhere)',
    // Install compatible coverage version for numba (coverage 8+ removed types.Tracer)
    postPipInstall: ['coverage<8'],
  },
  {
    name: 'whisper-diarize-local',
    packages: ['faster-whisper', 'resemblyzer', 'librosa', 'scikit-learn'],
    testImport:
      'from faster_whisper import WhisperModel; from resemblyzer import VoiceEncoder; import librosa',
    description: 'Speech-to-text with LOCAL speaker diarization (no API needed)',
    // Remove coverage to fix numba compatibility (coverage 8+ removed types.Tracer)
    removePackages: ['coverage'],
  },
  {
    name: 'eventkit',
    platforms: ['darwin'],
    packages: ['pyobjc-framework-EventKit', 'pyobjc-framework-Contacts'],
    testImport: 'from EventKit import EKEventStore',
    description: 'Apple Calendar/Contacts integration',
  },
  {
    name: 'kokoro-tts',
    platforms: ['win32', 'linux'],
    packages: ['kokoro-onnx', 'soundfile', 'espeakng-loader', 'misaki[en]', 'num2words', 'spacy'],
    testImport: 'import kokoro_onnx',
    description: 'Kokoro TTS (ONNX runtime)',
    postInstall: async venvPython => {
      console.log('📥 Installing spacy English model...');
      const spacyResult = spawnSync(venvPython, ['-m', 'spacy', 'download', 'en_core_web_sm'], {
        stdio: 'inherit',
        timeout: 180000,
      });
      if (spacyResult.status !== 0) {
        console.warn('⚠️  Failed to install spacy model, pronunciation control may not work');
      }
    },
  },
  {
    name: 'home-assistant',
    packages: ['homeassistant'],
    testImport: 'import homeassistant',
    description: 'Home Assistant Core (local smart home hub)',
  },
  {
    name: 'vision',
    packages: ['ultralytics>=8.1.0', 'easyocr>=1.7.1', 'numpy', 'onnxruntime>=1.17.0', 'pillow'],
    testImport: 'from ultralytics import YOLO; import easyocr',
    description: 'Screen vision analysis (YOLO + OCR)',
    postInstall: async venvPython => {
      console.log('📥 Downloading UI YOLO model (yolov8n)...');
      const modelDir = path.join(VENV_BASE, 'vision', 'models');
      fs.mkdirSync(modelDir, { recursive: true });

      const runtimeAssetBaseUrl = resolveRuntimeAssetBaseUrl();
      const modelUrl =
        process.env.AGLIT_VISION_MODEL_URL ||
        (runtimeAssetBaseUrl ? `${runtimeAssetBaseUrl}/yolov8n.pt` : null);
      const modelPath = path.join(modelDir, 'yolov8n.pt');

      if (!fs.existsSync(modelPath) || fs.statSync(modelPath).size < 5_000_000) {
        if (!modelUrl) {
          throw new Error(
            'No UI YOLO model URL configured. Set AGLIT_VISION_MODEL_URL or runtime asset base env.'
          );
        }
        const result = spawnSync('curl', ['-L', '-o', modelPath, modelUrl], { stdio: 'inherit' });
        if (result.status !== 0) {
          throw new Error('Failed to download UI YOLO model (yolov8n)');
        }
        const stats = fs.statSync(modelPath);
        if (stats.size < 5_000_000) {
          fs.unlinkSync(modelPath);
          throw new Error(
            `Downloaded YOLO model is too small (${stats.size} bytes), download may have failed`
          );
        }
        console.log(`✅ UI YOLO model downloaded (${(stats.size / 1024 / 1024).toFixed(1)}MB)`);
      } else {
        console.log('✅ UI YOLO model already exists');
      }

      const resourcesModelDir = path.join(__dirname, '..', '..', 'resources', 'vision', 'models');
      const resourcesModelPath = path.join(resourcesModelDir, 'yolov8n.pt');
      try {
        fs.mkdirSync(resourcesModelDir, { recursive: true });
        const existingSize = fs.existsSync(resourcesModelPath)
          ? fs.statSync(resourcesModelPath).size
          : 0;
        if (existingSize < 5_000_000) {
          fs.copyFileSync(modelPath, resourcesModelPath);
          console.log('✅ UI YOLO model copied to resources directory');
        }
      } catch (copyError) {
        console.warn(`⚠️  Could not copy model to resources: ${copyError.message}`);
      }

      console.log('📥 Pre-downloading EasyOCR models (this may take a few minutes)...');
      const easyocrScript = `
import easyocr
import sys
try:
    reader = easyocr.Reader(['en'], gpu=False, verbose=True)
    print('EasyOCR models downloaded successfully')
except Exception as e:
    print(f'Warning: EasyOCR model download failed: {e}', file=sys.stderr)
`;
      const result = spawnSync(venvPython, ['-c', easyocrScript], {
        stdio: 'inherit',
        timeout: 300000,
      });
      if (result.status !== 0) {
        console.warn('⚠️  EasyOCR model pre-download failed, will download on first use');
      }
    },
  },
];

const args = process.argv.slice(2);
const selectedEnvs = new Set();
let showList = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--env' && i + 1 < args.length) {
    const names = args[++i]
      .split(',')
      .map(name => name.trim())
      .filter(Boolean);
    names.forEach(name => selectedEnvs.add(resolveEnvName(name)));
  } else if (arg === '--list') {
    showList = true;
  } else {
    console.warn(`Unknown argument: ${arg}`);
  }
}

if (showList) {
  console.log('Available environments:');
  ENVIRONMENTS.forEach(env => console.log(`  - ${env.name}`));
  process.exit(0);
}

if (selectedEnvs.size > 0) {
  const unknown = Array.from(selectedEnvs).filter(
    name => !ENVIRONMENTS.some(env => env.name === name)
  );
  if (unknown.length > 0) {
    console.error(`Unknown environment(s): ${unknown.join(', ')}`);
    process.exit(1);
  }
}

function findSystemPython() {
  const candidates = [];
  if (process.env.PYTHON3 && process.env.PYTHON3.trim().length > 0) {
    candidates.push(process.env.PYTHON3.trim());
  }

  // Prefer Python 3.11/3.12 for numba/mlx-whisper compatibility (3.13+ has issues)
  if (process.platform === 'darwin') {
    // Python.org installer paths (installed by scripts/install-python.js)
    candidates.push('/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11');
    candidates.push('/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12');
    // Homebrew paths - arm64 first, then intel
    candidates.push('/opt/homebrew/bin/python3.11');
    candidates.push('/opt/homebrew/bin/python3.12');
    candidates.push('/usr/local/bin/python3.11');
    candidates.push('/usr/local/bin/python3.12');
  }
  candidates.push('python3.11', 'python3.12');
  // Fall back to python3/python only if 3.11/3.12 not found
  candidates.push('python3', 'python');

  for (const cmd of candidates) {
    const result = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (result.status === 0) {
      return cmd;
    }
  }

  return null;
}

async function setupEnvironment(env, retryCount = 0) {
  const {
    name,
    packages,
    packagesByPlatform,
    testImport,
    testImportByPlatform,
    description,
    postInstall,
  } = env;
  const resolvedPackages = packagesByPlatform?.[process.platform] || packages || [];
  const resolvedTestImport = testImportByPlatform?.[process.platform] || testImport || '';
  const MAX_RETRIES = 1;

  console.log(`\n🔧 Setting up ${name} environment (${description})...`);

  maybeMigrateLegacyEnv(name);

  const venvDir = path.join(VENV_BASE, name);
  const venvPython = getVenvPythonPath(venvDir);

  // Check if already set up and fully functional
  if (fs.existsSync(venvPython)) {
    // First verify the Python binary is executable
    const versionCheck = spawnSync(venvPython, ['--version'], { encoding: 'utf8' });
    if (versionCheck.status !== 0) {
      console.log(`⚠️  ${name} venv Python is not executable, recreating...`);
      fs.rmSync(venvDir, { recursive: true, force: true });
    } else {
      // Check if pip is healthy
      const pipCheck = spawnSync(venvPython, ['-m', 'pip', 'check'], { encoding: 'utf8' });
      if (pipCheck.status !== 0) {
        console.log(`⚠️  ${name} venv has dependency conflicts, recreating...`);
        console.log(`   pip check output: ${pipCheck.stdout || pipCheck.stderr}`);
        fs.rmSync(venvDir, { recursive: true, force: true });
      } else {
        // Check if the actual package import works
        const checkResult = spawnSync(venvPython, ['-c', resolvedTestImport], { encoding: 'utf8' });
        if (checkResult.status === 0) {
          console.log(`✅ ${name} environment already exists and is valid`);
          writeStatusMarker(name);
          return true;
        }
        console.log(`⚠️  ${name} environment exists but import test failed, recreating...`);
        console.log(`   Import error: ${checkResult.stderr || 'unknown'}`);
        fs.rmSync(venvDir, { recursive: true, force: true });
      }
    }
  }

  // Find system Python
  const systemPython = findSystemPython();
  if (!systemPython) {
    console.error(`❌ Python 3 not found. Please install Python 3.8+`);
    return false;
  }

  console.log(`Using ${systemPython} to create virtual environment`);

  // Ensure parent directory exists and venv directory is clean
  fs.mkdirSync(VENV_BASE, { recursive: true });
  if (fs.existsSync(venvDir)) {
    fs.rmSync(venvDir, { recursive: true, force: true });
  }

  // Create virtual environment
  console.log('📦 Creating virtual environment...');
  const venvResult = spawnSync(systemPython, ['-m', 'venv', venvDir], {
    encoding: 'utf8',
    stdio: 'inherit',
  });

  if (venvResult.status !== 0) {
    console.error(`❌ Failed to create virtual environment for ${name}`);
    return false;
  }

  // Upgrade pip first (important for compatibility with newer packages)
  console.log('⬆️  Upgrading pip...');
  const pipUpgrade = spawnSync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], {
    stdio: 'inherit',
  });
  if (pipUpgrade.status !== 0) {
    console.warn(`⚠️  pip upgrade failed, continuing with existing pip version`);
  }

  // Install packages with --no-cache-dir to avoid stale cache issues
  console.log(`📥 Installing packages: ${resolvedPackages.join(', ')}...`);
  const installResult = spawnSync(
    venvPython,
    ['-m', 'pip', 'install', '--no-cache-dir', ...resolvedPackages],
    {
      encoding: 'utf8',
      stdio: 'inherit',
    }
  );

  if (installResult.status !== 0) {
    console.error(`❌ Failed to install packages for ${name}`);

    // On failure, try to clean up and retry once
    if (retryCount < MAX_RETRIES) {
      console.log(`🔄 Retrying ${name} setup with fresh environment...`);
      fs.rmSync(venvDir, { recursive: true, force: true });

      // Also clear pip cache for this package to avoid version conflicts
      console.log(`🧹 Clearing pip cache...`);
      spawnSync(systemPython, ['-m', 'pip', 'cache', 'purge'], { stdio: 'inherit' });

      return setupEnvironment(env, retryCount + 1);
    }
    return false;
  }

  // Remove problematic packages that cause compatibility issues
  const { removePackages } = env;
  if (removePackages && removePackages.length > 0) {
    console.log(`🗑️  Removing incompatible packages: ${removePackages.join(', ')}...`);
    const uninstallResult = spawnSync(
      venvPython,
      ['-m', 'pip', 'uninstall', '-y', ...removePackages],
      { encoding: 'utf8', stdio: 'pipe' }
    );
    // Don't fail if uninstall fails - the package might not be installed
    if (uninstallResult.status === 0) {
      console.log(`✓ Removed ${removePackages.join(', ')}`);
    }
  }

  // Install compatibility packages after main installation
  const { postPipInstall } = env;
  if (postPipInstall && postPipInstall.length > 0) {
    console.log(`📦 Installing compatibility packages: ${postPipInstall.join(', ')}...`);
    const postInstallResult = spawnSync(
      venvPython,
      ['-m', 'pip', 'install', '--no-cache-dir', ...postPipInstall],
      { encoding: 'utf8', stdio: 'inherit' }
    );
    if (postInstallResult.status !== 0) {
      console.warn(`⚠️  Failed to install some compatibility packages`);
    }
  }

  // Verify installation
  console.log('✓ Verifying installation...');
  const verifyResult = spawnSync(venvPython, ['-c', resolvedTestImport], {
    encoding: 'utf8',
  });

  if (verifyResult.status !== 0) {
    console.error(`❌ Failed to verify ${name} installation`);
    console.error(verifyResult.stderr);

    // On verification failure, retry once with clean slate
    if (retryCount < MAX_RETRIES) {
      console.log(`🔄 Verification failed, retrying ${name} setup...`);
      fs.rmSync(venvDir, { recursive: true, force: true });
      return setupEnvironment(env, retryCount + 1);
    }
    return false;
  }

  // Run post-install if defined
  if (postInstall) {
    try {
      await postInstall(venvPython);
    } catch (postInstallError) {
      console.warn(`⚠️  Post-install for ${name} failed: ${postInstallError}`);
      // Don't fail the entire setup for post-install issues
    }
  }

  console.log(`✅ ${name} environment ready`);
  writeStatusMarker(name);
  return true;
}

function isEnvSupported(env) {
  return !env.platforms || env.platforms.includes(process.platform);
}

async function main() {
  console.log('🐍 Setting up Python environments for Aglit AI...\n');

  let successCount = 0;
  let failCount = 0;

  const environments =
    selectedEnvs.size > 0 ? ENVIRONMENTS.filter(env => selectedEnvs.has(env.name)) : ENVIRONMENTS;
  const supportedEnvs = environments.filter(env => isEnvSupported(env));
  const skippedEnvs = environments.filter(env => !isEnvSupported(env));

  if (skippedEnvs.length > 0) {
    console.warn(
      `⚠️  Skipping unsupported environments on ${process.platform}: ${skippedEnvs
        .map(env => env.name)
        .join(', ')}`
    );
  }

  if (supportedEnvs.length === 0) {
    console.log('No environments selected.');
    return;
  }

  for (const env of supportedEnvs) {
    const success = await setupEnvironment(env);
    if (success) {
      successCount++;
    } else {
      failCount++;
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log(`✅ ${successCount} environment(s) set up successfully`);
  if (failCount > 0) {
    console.log(`❌ ${failCount} environment(s) failed`);
    process.exit(1);
  }
  console.log('='.repeat(60));
}

main().catch(error => {
  console.error('❌ Setup failed:', error);
  process.exit(1);
});
