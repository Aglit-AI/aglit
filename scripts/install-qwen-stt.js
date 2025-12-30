#!/usr/bin/env node

/**
 * NVIDIA Canary-Qwen-2.5B Installation Script
 *
 * Automatically installs the Canary-Qwen STT model for speech-to-text support
 * Creates a Python virtual environment and installs NeMo toolkit
 *
 * Model: nvidia/canary-qwen-2.5b
 * - #1 on Open ASR Leaderboard (5.63% WER)
 * - 2.5B parameters
 * - English only
 * - Optimal for audio <= 40s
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

const VENV_DIR = path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'qwen-stt');
const VENV_PYTHON = path.join(VENV_DIR, 'bin', 'python3');
const VENV_PYTHON_WIN = path.join(VENV_DIR, 'Scripts', 'python.exe');

const STATUS_DIR = path.join(os.homedir(), '.aglit-ai', 'status');
const QWEN_MARKER = path.join(STATUS_DIR, 'qwen-stt-installed.json');

function writeStatusMarker() {
  try {
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      QWEN_MARKER,
      JSON.stringify({ installedAt: new Date().toISOString() }),
      'utf8'
    );
  } catch (error) {
    console.warn(
      `[QwenSTTInstaller] Failed to write status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

function clearStatusMarker() {
  try {
    if (fs.existsSync(QWEN_MARKER)) {
      fs.unlinkSync(QWEN_MARKER);
    }
  } catch (error) {
    console.warn(
      `[QwenSTTInstaller] Failed to clear status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

class QwenSTTInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    console.log(`🏠 home directory: ${os.homedir()}`);
    this.arch = os.arch();
    this.options = {
      logPrefix: '[QwenSTTInstaller]',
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
    const { allowFail = false, quiet = false, maxBuffer = 1024 * 1024 * 100, timeout = 900000 } = options;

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

  async isQwenSTTInstalled() {
    if (!await this.isVenvInstalled()) {
      return false;
    }

    try {
      const result = await this.runCommand(
        `"${this.venvPython}" -c "from nemo.collections.speechlm2.models import SALM; print('ok')"`,
        { allowFail: true, quiet: true }
      );
      return result.code === 0;
    } catch (error) {
      return false;
    }
  }

  async createVirtualEnvironment() {
    const pythonCommand = await this.getPythonCommand();
    if (!pythonCommand) {
      throw new Error('Python not found. Please ensure Python 3.10+ is installed.');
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

  async installNeMo() {
    this.log('📥 Installing NeMo toolkit with ASR support...');
    this.log('    This may take several minutes as it installs PyTorch, NeMo, and dependencies...');

    await this.runCommand(`"${this.venvPython}" -m ensurepip --upgrade`, {
      allowFail: true,
    });

    // Upgrade pip first
    await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade pip`,
      { allowFail: true, timeout: 120000 }
    );

    // Install PyTorch first (required by NeMo)
    this.log('📥 Installing PyTorch...');
    const pytorchResult = await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade torch torchaudio`,
      { allowFail: true, timeout: 600000 }
    );

    if (pytorchResult.code !== 0) {
      this.warn('PyTorch installation had issues, continuing...');
    }

    // Install librosa for audio loading
    this.log('📥 Installing librosa...');
    await this.runCommand(
      `"${this.venvPython}" -m pip install librosa`,
      { allowFail: true, timeout: 120000 }
    );

    // Install NeMo toolkit from GitHub (latest trunk)
    this.log('📥 Installing NeMo toolkit from GitHub...');
    const nemoResult = await this.runCommand(
      `"${this.venvPython}" -m pip install --upgrade "nemo_toolkit[asr] @ git+https://github.com/NVIDIA/NeMo.git"`,
      { allowFail: true, timeout: 900000 }  // 15 minutes for NeMo
    );

    if (nemoResult.code !== 0) {
      throw new Error(`Failed to install NeMo toolkit: ${nemoResult.stderr}`);
    }

    this.log('✅ NeMo toolkit installed successfully');
  }

  async predownloadModel() {
    this.log('📦 Pre-downloading NVIDIA Canary-Qwen-2.5B model...');
    this.log('    This will download the 2.5B parameter model (~5GB)...');

    // Create a simple test script to trigger model download
    const testScript = `
import os
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

try:
    from nemo.collections.speechlm2.models import SALM
    print("Loading nvidia/canary-qwen-2.5b model...")
    model = SALM.from_pretrained('nvidia/canary-qwen-2.5b')
    print("Model downloaded and loaded successfully")
except Exception as e:
    print(f"Error: {e}")
    exit(1)
`;

    const testFile = path.join(os.tmpdir(), 'qwen_stt_test.py');
    await fs.promises.writeFile(testFile, testScript);

    try {
      const result = await this.runCommand(
        `"${this.venvPython}" "${testFile}"`,
        { allowFail: true, timeout: 900000 } // 15 minutes for model download
      );

      if (result.code === 0) {
        this.log('✅ Model pre-downloaded and loaded successfully');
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
    this.log('🔍 Verifying Canary-Qwen-2.5B installation...');

    const result = await this.runCommand(
      `"${this.venvPython}" -c "from nemo.collections.speechlm2.models import SALM; print('Canary-Qwen-2.5B ready')"`,
      { allowFail: true, quiet: true }
    );

    if (result.code === 0) {
      this.log('✅ Canary-Qwen-2.5B installation verified');
      this.log(`    ${result.stdout.trim()}`);
      return true;
    } else {
      this.warn('❌ Canary-Qwen-2.5B verification failed');
      return false;
    }
  }

  async install() {
    try {
      this.log('🚀 Starting NVIDIA Canary-Qwen-2.5B installation...');
      this.log('    Model: nvidia/canary-qwen-2.5b (2.5B params, #1 Open ASR Leaderboard)');

      // Check if already installed
      if (await this.isQwenSTTInstalled()) {
        this.log('✅ Canary-Qwen-2.5B is already installed');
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
        this.log('♻️ Recreating Qwen STT virtual environment...');
        await fs.promises.rm(VENV_DIR, { recursive: true, force: true });
      }
      await this.createVirtualEnvironment();

      // Install NeMo
      await this.installNeMo();

      // Pre-download model
      await this.predownloadModel();

      // Verify installation
      const verified = await this.verifyInstallation();

      if (verified) {
        this.log('🎉 Canary-Qwen-2.5B installation completed successfully!');
        this.log('');
        this.log('🎤 Speech-to-text is now available in the application');
        this.log('   nvidia/canary-qwen-2.5b: #1 on Open ASR Leaderboard (5.63% WER)');
        this.log('   English only, optimal for audio <= 40s');
        this.log('');
        writeStatusMarker();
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

async function ensureQwenSTT(options = {}) {
  const installer = new QwenSTTInstaller(options);
  return installer.install();
}

module.exports = {
  QwenSTTInstaller,
  ensureQwenSTT,
};

if (require.main === module) {
  ensureQwenSTT()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[QwenSTTInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
