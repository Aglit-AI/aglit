#!/usr/bin/env node

/**
 * Whisper Installation Script
 *
 * Automatically installs Faster-Whisper for speech-to-text support
 * Creates a Python virtual environment and installs the required packages
 * Faster-Whisper is 4-8x faster than OpenAI Whisper with the same accuracy
 */

const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Import dependency installers
let ensurePython, ensureFFmpeg;

const pythonInstallerCandidates = [
  path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'scripts', 'install-python.js'),
  path.join(__dirname, 'install-python.js'),
  path.join(__dirname, '..', '..', 'scripts', 'install', 'install-python.js'),
];

const ffmpegInstallerCandidates = [
  path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'scripts', 'install-ffmpeg.js'),
  path.join(__dirname, 'install-ffmpeg.js'),
  path.join(__dirname, '..', '..', 'scripts', 'install', 'install-ffmpeg.js'),
];

for (const candidate of pythonInstallerCandidates) {
  try {
    if (fs.existsSync(candidate)) {
      ({ ensurePython } = require(candidate));
      break;
    }
  } catch (error) {
    // Try next candidate
  }
}

for (const candidate of ffmpegInstallerCandidates) {
  try {
    if (fs.existsSync(candidate)) {
      ({ ensureFFmpeg } = require(candidate));
      break;
    }
  } catch (error) {
    // Try next candidate
  }
}

if (typeof ensurePython !== 'function') {
  ensurePython = null;
}

if (typeof ensureFFmpeg !== 'function') {
  ensureFFmpeg = null;
}

const VENV_DIR = path.join(
  os.homedir(),
  '.aglit-ai',
  'python-venvs',
  process.platform,
  'whisper'
);
const VENV_PYTHON = path.join(VENV_DIR, 'bin', 'python3');
const VENV_PYTHON_WIN = path.join(VENV_DIR, 'Scripts', 'python.exe');

const STATUS_DIR = path.join(os.homedir(), '.aglit-ai', 'status');
const WHISPER_MARKER = path.join(STATUS_DIR, 'whisper-installed.json');

function writeStatusMarker() {
  try {
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      WHISPER_MARKER,
      JSON.stringify({ installedAt: new Date().toISOString() }),
      'utf8'
    );
  } catch (error) {
    console.warn(
      `[WhisperInstaller] Failed to write status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

function clearStatusMarker() {
  try {
    if (fs.existsSync(WHISPER_MARKER)) {
      fs.unlinkSync(WHISPER_MARKER);
    }
  } catch (error) {
    console.warn(
      `[WhisperInstaller] Failed to clear status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

class WhisperInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    console.log(`🏠 home directory: ${os.homedir()}`);
    this.arch = os.arch();
    this.options = {
      logPrefix: '[WhisperInstaller]',
      model: 'base', // Default model to pre-download
      ...options,
    };
    this.logPrefix = this.options.logPrefix;
    this.isWindows = this.platform === 'win32';
    this.venvPython = this.isWindows ? VENV_PYTHON_WIN : VENV_PYTHON;
  }

  log(message) {
    console.log(`${this.logPrefix} ${message}`);
  }

  warn(message) {
    console.warn(`${this.logPrefix} ${message}`);
  }

  ensureCtranslate2RocmShim() {
    if (!this.isWindows) {
      return;
    }
    try {
      const rocmBins = [
        path.join(VENV_DIR, 'Lib', 'site-packages', '_rocm_sdk_core', 'bin'),
        path.join(VENV_DIR, 'Lib', 'site-packages', '_rocm_sdk_libraries_custom', 'bin'),
      ];
      for (const rocmBin of rocmBins) {
        fs.mkdirSync(rocmBin, { recursive: true });
      }
      this.log('✅ Ensured ctranslate2 ROCm shim directories exist');
    } catch (error) {
      this.warn(
        `⚠️ Failed to create ctranslate2 ROCm shim directory: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
  }

  runCommand(command, options = {}) {
    const { allowFail = false, quiet = false, maxBuffer = 1024 * 1024 * 50, timeout = 300000 } = options;

    return new Promise((resolve, reject) => {
      const child = exec(command, { maxBuffer, timeout }, (error, stdout = '', stderr = '') => {
        if (error && !allowFail) {
          const message = (stderr || stdout || error.message || '').toString().trim();
          reject(new Error(message || `Command failed: ${command}`));
          return;
        }

        resolve({
          stdout,
          stderr,
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        });
      });

      if (!quiet && child.stdout) {
        child.stdout.on('data', chunk => {
          const lines = chunk.toString().split(/\r?\n/);
          lines.forEach(line => {
            const trimmed = line.trim();
            if (trimmed) {
              this.log(trimmed);
            }
          });
        });
      }

      if (!quiet && child.stderr) {
        child.stderr.on('data', chunk => {
          const lines = chunk.toString().split(/\r?\n/).filter(Boolean);
          lines.forEach(line => {
            // Whisper writes download progress to stderr, which is normal
            if (line.includes('%|') || line.includes('Downloading')) {
              // Show progress but at info level
              console.log(`${this.logPrefix} ${line}`);
            } else if (line.trim()) {
              this.warn(line);
            }
          });
        });
      }

      child.on('error', error => {
        if (allowFail) {
          resolve({ stdout: '', stderr: error.message || '', code: typeof error.code === 'number' ? error.code : 1 });
        } else {
          reject(error);
        }
      });
    });
  }

  async getPythonCommand() {
    // Check if we can find a suitable Python command
    const candidates = this.isWindows 
      ? ['python', 'py -3', 'python3']
      : ['python3', 'python'];

    for (const candidate of candidates) {
      try {
        const result = await this.runCommand(`${candidate} --version`, { allowFail: true, quiet: true });
        if (result.code === 0) {
          return candidate;
        }
      } catch (error) {
        // Continue to next candidate
      }
    }

    return null;
  }

  async isVenvInstalled() {
    try {
      return fs.existsSync(this.venvPython);
    } catch (error) {
      return false;
    }
  }

  async isWhisperInstalled() {
    if (!await this.isVenvInstalled()) {
      return false;
    }

    try {
      const result = await this.runCommand(`"${this.venvPython}" -c "from faster_whisper import WhisperModel; print('ok')"`, {
        allowFail: true,
        quiet: true
      });
      return result.code === 0;
    } catch (error) {
      return false;
    }
  }

  async createVirtualEnvironment() {
    const pythonCommand = await this.getPythonCommand();
    if (!pythonCommand) {
      throw new Error('Python not found. Please ensure Python 3.8+ is installed.');
    }

    this.log('📦 Creating Python virtual environment...');
    
    // Create directory
    await fs.promises.mkdir(VENV_DIR, { recursive: true });

    // Create venv
    const result = await this.runCommand(`${pythonCommand} -m venv "${VENV_DIR}"`, { allowFail: true });
    if (result.code !== 0) {
      throw new Error(`Failed to create virtual environment: ${result.stderr}`);
    }

    this.log('✅ Virtual environment created');
  }

  async installWhisper() {
    this.log('📥 Installing Faster-Whisper (this may take several minutes)...');

    await this.runCommand(`"${this.venvPython}" -m ensurepip --upgrade`, {
      allowFail: true,
    });

    const result = await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade --disable-pip-version-check faster-whisper`,
      { allowFail: true, timeout: 600000 }
    );

    if (result.code !== 0) {
      throw new Error(`Failed to install Faster-Whisper: ${result.stderr}`);
    }

    this.log('✅ Faster-Whisper installed successfully');
    this.ensureCtranslate2RocmShim();

    // Install audio preprocessing dependencies (scipy, noisereduce, librosa)
    // These improve STT quality with high-pass filtering and spectral denoising
    this.log('📥 Installing audio preprocessing dependencies...');
    const preprocessResult = await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade --disable-pip-version-check scipy noisereduce librosa`,
      { allowFail: true, timeout: 300000 }
    );

    if (preprocessResult.code !== 0) {
      this.warn('⚠️ Audio preprocessing dependencies failed to install (optional)');
      this.warn('   STT will work but without noise reduction');
    } else {
      this.log('✅ Audio preprocessing dependencies installed');
    }
  }

  async predownloadModel() {
    if (!this.options.model) {
      return;
    }

    this.ensureCtranslate2RocmShim();
    this.log(`📦 Pre-downloading Faster-Whisper model: ${this.options.model}...`);
    this.log('    This will download the model and may take a few minutes...');

    // Create a simple test script to trigger model download
    const testScript = `
from faster_whisper import WhisperModel
import tempfile
import os

try:
    # Load model (this will download it)
    model = WhisperModel("${this.options.model}", device="cpu", compute_type="int8")
    print("Model downloaded successfully")

    # Test with a simple audio file (silence)
    import numpy as np
    sample_rate = 16000
    duration = 1  # 1 second
    samples = np.zeros(int(sample_rate * duration), dtype=np.float32)

    # Save temporary audio file
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        import wave
        with wave.open(f.name, 'wb') as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(sample_rate)
            wav_file.writeframes((samples * 32767).astype(np.int16).tobytes())

        # Test transcription
        segments, info = model.transcribe(f.name)
        list(segments)  # Consume the generator
        print("Test transcription successful")

        # Clean up
        os.unlink(f.name)

except Exception as e:
    print(f"Error: {e}")
    exit(1)
`;

    const testFile = path.join(os.tmpdir(), 'whisper_test.py');
    await fs.promises.writeFile(testFile, testScript);

    try {
      const result = await this.runCommand(
        `"${this.venvPython}" "${testFile}"`,
        { allowFail: true, timeout: 600000 } // 10 minutes for model download
      );

      if (result.code === 0) {
        this.log('✅ Model pre-downloaded and tested successfully');
      } else {
        this.warn('Model pre-download failed, but installation can continue');
        this.warn('Model will be downloaded on first use');
      }
    } finally {
      // Clean up test file
      try {
        await fs.promises.unlink(testFile);
      } catch (error) {
        // Ignore cleanup errors
      }
    }
  }

  async verifyInstallation() {
    this.log('🔍 Verifying Faster-Whisper installation...');
    this.ensureCtranslate2RocmShim();

    const result = await this.runCommand(
      `"${this.venvPython}" -c "from faster_whisper import WhisperModel; import faster_whisper; print('Faster-Whisper version:', faster_whisper.__version__)"`,
      { allowFail: true, quiet: true }
    );

    if (result.code === 0) {
      this.log('✅ Faster-Whisper installation verified');
      this.log(`    ${result.stdout.trim()}`);
      return true;
    } else {
      this.warn('❌ Faster-Whisper verification failed');
      return false;
    }
  }

  async install() {
    try {
      this.log('🚀 Starting Whisper installation...');

      // Check if already installed
      if (await this.isWhisperInstalled()) {
        this.log('✅ Whisper is already installed');
        const verified = await this.verifyInstallation();
        if (verified) {
          writeStatusMarker();
        }
        if (!verified) {
          clearStatusMarker();
        }
        return verified;
      }

      // Ensure dependencies are available
      if (typeof ensurePython === 'function') {
        this.log('🐍 Ensuring Python is available...');
        const pythonReady = await ensurePython({ logPrefix: `${this.logPrefix}:python` });
        if (!pythonReady) {
          throw new Error('Python installation failed or was declined');
        }
      }

      if (typeof ensureFFmpeg === 'function') {
        this.log('🎵 Ensuring FFmpeg is available...');
        const ffmpegReady = await ensureFFmpeg({ logPrefix: `${this.logPrefix}:ffmpeg` });
        if (!ffmpegReady) {
          this.warn('FFmpeg installation failed, but continuing with Whisper installation');
          this.warn('Audio processing may not work correctly without FFmpeg');
        }
      }

      // Ensure clean virtual environment
      if (await this.isVenvInstalled()) {
        this.log('♻️ Recreating Whisper virtual environment...');
        await fs.promises.rm(VENV_DIR, { recursive: true, force: true });
      }
      await this.createVirtualEnvironment();

      // Install Whisper
      await this.installWhisper();

      // Pre-download model
      await this.predownloadModel();

      // Verify installation
      const verified = await this.verifyInstallation();

      if (verified) {
        this.log('🎉 Whisper installation completed successfully!');
        this.log('');
        this.log('🎤 Speech-to-text is now available in the application');
        this.log('   The first transcription may take a moment as models are loaded');
        this.log('');
        try {
          fs.mkdirSync(STATUS_DIR, { recursive: true });
          fs.writeFileSync(WHISPER_MARKER, JSON.stringify({ installedAt: new Date().toISOString() }), 'utf8');
        } catch (markerError) {
          this.warn(`Failed to write Whisper status marker: ${markerError instanceof Error ? markerError.message : markerError}`);
        }
        return true;
      } else {
        throw new Error('Installation verification failed');
      }
    } catch (error) {
      this.log(`❌ Installation failed: ${error.message}`);
      clearStatusMarker();
      return false;
    }
  }
}

async function ensureWhisper(options = {}) {
  const installer = new WhisperInstaller(options);
  return installer.install();
}

module.exports = {
  WhisperInstaller,
  ensureWhisper,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const options = {};
  
  // Parse command line arguments
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--model' && i + 1 < args.length) {
      options.model = args[i + 1];
      i++;
    }
  }

  ensureWhisper(options)
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[WhisperInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
