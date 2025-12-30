#!/usr/bin/env node

/**
 * Moonshine Installation Script
 *
 * Automatically installs Moonshine ONNX for speech-to-text support
 * Creates a Python virtual environment and installs the required packages
 * Moonshine is 5-15x faster than Whisper with comparable accuracy and lower memory
 */

const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Import dependency installers
let ensurePython;

const pythonInstallerCandidates = [
  path.join(__dirname, '..', 'packages', 'desktop-app', 'scripts', 'install-python.js'),
  path.join(__dirname, 'install-python.js'),
  path.join(__dirname, '..', 'scripts', 'install-python.js'),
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

if (typeof ensurePython !== 'function') {
  ensurePython = null;
}

const VENV_DIR = path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'moonshine');
const VENV_PYTHON = path.join(VENV_DIR, 'bin', 'python3');
const VENV_PYTHON_WIN = path.join(VENV_DIR, 'Scripts', 'python.exe');

const STATUS_DIR = path.join(os.homedir(), '.aglit-ai', 'status');
const MOONSHINE_MARKER = path.join(STATUS_DIR, 'moonshine-installed.json');

function writeStatusMarker() {
  try {
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      MOONSHINE_MARKER,
      JSON.stringify({ installedAt: new Date().toISOString() }),
      'utf8'
    );
  } catch (error) {
    console.warn(
      `[MoonshineInstaller] Failed to write status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

function clearStatusMarker() {
  try {
    if (fs.existsSync(MOONSHINE_MARKER)) {
      fs.unlinkSync(MOONSHINE_MARKER);
    }
  } catch (error) {
    console.warn(
      `[MoonshineInstaller] Failed to clear status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

class MoonshineInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    console.log(`🏠 home directory: ${os.homedir()}`);
    this.arch = os.arch();
    this.options = {
      logPrefix: '[MoonshineInstaller]',
      model: 'tiny', // Default model (tiny or base)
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
            // Show progress but at info level
            if (line.includes('%|') || line.includes('Downloading')) {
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

  async isMoonshineInstalled() {
    if (!await this.isVenvInstalled()) {
      return false;
    }

    try {
      const result = await this.runCommand(`"${this.venvPython}" -c "import moonshine_onnx; print('ok')"`, {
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

  async installMoonshine() {
    this.log('📥 Installing Moonshine ONNX (this may take a minute)...');

    await this.runCommand(`"${this.venvPython}" -m ensurepip --upgrade`, {
      allowFail: true,
    });

    // Install moonshine-onnx from GitHub
    const result = await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade --disable-pip-version-check "useful-moonshine-onnx@git+https://github.com/usefulsensors/moonshine.git#subdirectory=moonshine-onnx"`,
      { allowFail: true, timeout: 600000 }
    );

    if (result.code !== 0) {
      throw new Error(`Failed to install Moonshine ONNX: ${result.stderr}`);
    }

    this.log('✅ Moonshine ONNX installed successfully');

    // Install audio preprocessing dependencies (scipy, noisereduce)
    // These improve STT quality with high-pass filtering and spectral denoising
    this.log('📥 Installing audio preprocessing dependencies...');
    const preprocessResult = await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade --disable-pip-version-check scipy noisereduce`,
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

    this.log(`📦 Pre-downloading Moonshine model: ${this.options.model}...`);
    this.log('    This will download the model and may take a minute...');

    // Create a simple test script to trigger model download
    const testScript = `
import moonshine_onnx
import tempfile
import os
import wave
import numpy as np

try:
    # Create a temporary audio file (1 second of silence)
    sample_rate = 16000
    duration = 1
    samples = np.zeros(int(sample_rate * duration), dtype=np.float32)

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        temp_path = f.name
        with wave.open(temp_path, 'wb') as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(sample_rate)
            wav_file.writeframes((samples * 32767).astype(np.int16).tobytes())

    # Load model and transcribe (this will download the model)
    result = moonshine_onnx.transcribe(temp_path, "moonshine/${this.options.model}")
    print("Model downloaded and tested successfully")

    # Clean up
    os.unlink(temp_path)

except Exception as e:
    print(f"Error: {e}")
    exit(1)
`;

    const testFile = path.join(os.tmpdir(), 'moonshine_test.py');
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
    this.log('🔍 Verifying Moonshine installation...');

    const result = await this.runCommand(
      `"${this.venvPython}" -c "import moonshine_onnx; print('Moonshine ONNX ready')"`,
      { allowFail: true, quiet: true }
    );

    if (result.code === 0) {
      this.log('✅ Moonshine installation verified');
      this.log(`    ${result.stdout.trim()}`);
      return true;
    } else {
      this.warn('❌ Moonshine verification failed');
      return false;
    }
  }

  async install() {
    try {
      this.log('🚀 Starting Moonshine installation...');

      // Check if already installed
      if (await this.isMoonshineInstalled()) {
        this.log('✅ Moonshine is already installed');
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

      // Ensure clean virtual environment
      if (await this.isVenvInstalled()) {
        this.log('♻️ Recreating Moonshine virtual environment...');
        await fs.promises.rm(VENV_DIR, { recursive: true, force: true });
      }
      await this.createVirtualEnvironment();

      // Install Moonshine
      await this.installMoonshine();

      // Pre-download model
      await this.predownloadModel();

      // Verify installation
      const verified = await this.verifyInstallation();

      if (verified) {
        this.log('🎉 Moonshine installation completed successfully!');
        this.log('');
        this.log('🎤 Speech-to-text is now available in the application');
        this.log('   Moonshine is 5-15x faster than Whisper with lower memory usage');
        this.log('');
        try {
          fs.mkdirSync(STATUS_DIR, { recursive: true });
          fs.writeFileSync(MOONSHINE_MARKER, JSON.stringify({ installedAt: new Date().toISOString() }), 'utf8');
        } catch (markerError) {
          this.warn(`Failed to write Moonshine status marker: ${markerError instanceof Error ? markerError.message : markerError}`);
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

async function ensureMoonshine(options = {}) {
  const installer = new MoonshineInstaller(options);
  return installer.install();
}

module.exports = {
  MoonshineInstaller,
  ensureMoonshine,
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

  ensureMoonshine(options)
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[MoonshineInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
