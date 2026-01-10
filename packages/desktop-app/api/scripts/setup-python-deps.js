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
 * Get user data path with tilde expansion support.
 * Uses AGLIT_USER_DATA_PATH env var if set, otherwise defaults to ~/.aglit-ai
 */
function getUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/') ? path.join(os.homedir(), override.slice(2)) : override;
  }
  return path.join(os.homedir(), '.aglit-ai');
}

const VENV_BASE = path.join(getUserDataPath(), 'python-venvs');
const STATUS_DIR = path.join(getUserDataPath(), 'status');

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

const ENVIRONMENTS = [
  {
    name: 'whisper',
    packages: ['mlx-whisper'],
    testImport: 'import mlx_whisper',
    description: 'Speech-to-text with MLX Whisper (Apple Silicon GPU, 99 languages)',
  },
  {
    name: 'whisper-diarize-local',
    packages: ['faster-whisper', 'resemblyzer', 'librosa', 'scikit-learn'],
    testImport:
      'from faster_whisper import WhisperModel; from resemblyzer import VoiceEncoder; import librosa',
    description: 'Speech-to-text with LOCAL speaker diarization (no API needed)',
  },
  {
    name: 'whisper-diarize',
    packages: ['whisperx'],
    testImport: 'import whisperx',
    description: 'Speech-to-text with speaker diarization (requires HF token)',
    postInstall: async venvPython => {
      console.log('ℹ️  Diarization requires a HuggingFace token.');
      console.log('   Get one at: https://huggingface.co/settings/tokens');
      console.log('   Then set HF_TOKEN environment variable or pass --hf-token to the script.');
      console.log('');
      console.log('   You also need to accept the pyannote model licenses:');
      console.log('   - https://huggingface.co/pyannote/speaker-diarization-3.1');
      console.log('   - https://huggingface.co/pyannote/segmentation-3.0');
    },
  },
  {
    name: 'eventkit',
    packages: ['pyobjc-framework-EventKit', 'pyobjc-framework-Contacts'],
    testImport: 'from EventKit import EKEventStore',
    description: 'Apple Calendar/Contacts integration',
  },
  {
    name: 'piper-tts',
    packages: ['piper-tts'],
    testImport: 'import piper',
    description: 'Text-to-speech with Piper',
    postInstall: async venvPython => {
      // Download the default voice model (en_US-lessac-medium)
      console.log('📥 Downloading en_US-lessac-medium voice model (default)...');
      const modelDir = path.join(VENV_BASE, 'piper-tts', 'models');
      fs.mkdirSync(modelDir, { recursive: true });

      const modelUrl =
        'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx';
      const configUrl =
        'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json';

      // Use curl to download
      const modelPath = path.join(modelDir, 'en_US-lessac-medium.onnx');
      const configPath = path.join(modelDir, 'en_US-lessac-medium.onnx.json');

      if (!fs.existsSync(modelPath)) {
        const result = spawnSync('curl', ['-L', '-o', modelPath, modelUrl], { stdio: 'inherit' });
        if (result.status !== 0) {
          console.warn('⚠️  Failed to download voice model');
        }
      }

      if (!fs.existsSync(configPath)) {
        const result = spawnSync('curl', ['-L', '-o', configPath, configUrl], { stdio: 'inherit' });
        if (result.status !== 0) {
          console.warn('⚠️  Failed to download voice config');
        }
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
    packages: ['ultralytics>=8.1.0', 'easyocr>=1.7.1', 'pillow'],
    testImport: 'from ultralytics import YOLO; import easyocr',
    description: 'Screen vision analysis (YOLO + OCR)',
    postInstall: async venvPython => {
      console.log('📥 Downloading UI YOLO model (yolov8n)...');
      const modelDir = path.join(VENV_BASE, 'vision', 'models');
      fs.mkdirSync(modelDir, { recursive: true });

      const modelUrl = 'https://github.com/ultralytics/assets/releases/download/v0.0.0/yolov8n.pt';
      const modelPath = path.join(modelDir, 'yolov8n.pt');

      if (!fs.existsSync(modelPath) || fs.statSync(modelPath).size < 5_000_000) {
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
    names.forEach(name => selectedEnvs.add(name));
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
  const { name, packages, testImport, description, postInstall } = env;
  const MAX_RETRIES = 1;

  console.log(`\n🔧 Setting up ${name} environment (${description})...`);

  const venvDir = path.join(VENV_BASE, name);
  const venvPython = path.join(venvDir, 'bin', 'python3');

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
        const checkResult = spawnSync(venvPython, ['-c', testImport], { encoding: 'utf8' });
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
  console.log(`📥 Installing packages: ${packages.join(', ')}...`);
  const installResult = spawnSync(
    venvPython,
    ['-m', 'pip', 'install', '--no-cache-dir', ...packages],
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

  // Verify installation
  console.log('✓ Verifying installation...');
  const verifyResult = spawnSync(venvPython, ['-c', testImport], {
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

async function main() {
  console.log('🐍 Setting up Python environments for Aglit AI...\n');

  let successCount = 0;
  let failCount = 0;

  const environments =
    selectedEnvs.size > 0 ? ENVIRONMENTS.filter(env => selectedEnvs.has(env.name)) : ENVIRONMENTS;

  if (environments.length === 0) {
    console.log('No environments selected.');
    return;
  }

  for (const env of environments) {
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
