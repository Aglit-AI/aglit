#!/usr/bin/env node

/**
 * Ollama Installation Script
 *
 * Automatically installs Ollama for local LLM support.
 * Ollama provides a simple way to run Llama, Mistral, Qwen, and other models locally.
 *
 * Supported platforms:
 * - macOS: Uses the official installer or Homebrew
 * - Linux: Uses the official install script
 * - Windows: Downloads the installer
 */

const { exec, execSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');

const STATUS_DIR = path.join(os.homedir(), '.aglit-ai', 'status');
const OLLAMA_MARKER = path.join(STATUS_DIR, 'ollama-installed.json');

// Default models to pull after installation
const DEFAULT_MODELS = ['qwen3:4b-instruct'];

function writeStatusMarker(models = []) {
  try {
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      OLLAMA_MARKER,
      JSON.stringify({
        installedAt: new Date().toISOString(),
        models,
      }),
      'utf8'
    );
  } catch (error) {
    console.warn(
      `[OllamaInstaller] Failed to write status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

function clearStatusMarker() {
  try {
    if (fs.existsSync(OLLAMA_MARKER)) {
      fs.unlinkSync(OLLAMA_MARKER);
    }
  } catch (error) {
    console.warn(
      `[OllamaInstaller] Failed to clear status marker: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
}

class OllamaInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.arch = os.arch();
    this.verbose = options.verbose || false;
    this.skipModels = options.skipModels || false;
    this.models = options.models || DEFAULT_MODELS;
  }

  log(message) {
    console.log(`[OllamaInstaller] ${message}`);
  }

  error(message) {
    console.error(`[OllamaInstaller] ERROR: ${message}`);
  }

  async isOllamaInstalled() {
    try {
      execSync('which ollama', { stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  }

  async isOllamaRunning() {
    try {
      const response = await fetch('http://localhost:11434/api/tags');
      return response.ok;
    } catch {
      return false;
    }
  }

  async getInstalledModels() {
    try {
      const response = await fetch('http://localhost:11434/api/tags');
      if (!response.ok) return [];
      const data = await response.json();
      return data.models?.map(m => m.name) || [];
    } catch {
      return [];
    }
  }

  async installMacOS() {
    this.log('Installing Ollama on macOS...');

    // Check if Homebrew is available
    try {
      execSync('which brew', { stdio: 'pipe' });
      this.log('Using Homebrew to install Ollama...');
      execSync('brew install ollama', { stdio: 'inherit' });
      return true;
    } catch {
      // Homebrew not available, use official installer
    }

    // Use official macOS installer
    this.log('Downloading official Ollama installer...');
    const installerUrl = 'https://ollama.com/download/Ollama-darwin.zip';
    const downloadPath = path.join(os.tmpdir(), 'Ollama-darwin.zip');

    return new Promise((resolve, reject) => {
      const file = fs.createWriteStream(downloadPath);
      https.get(installerUrl, response => {
        if (response.statusCode === 302 || response.statusCode === 301) {
          // Follow redirect
          https.get(response.headers.location, redirectResponse => {
            redirectResponse.pipe(file);
            file.on('finish', async () => {
              file.close();
              this.log('Extracting Ollama...');
              try {
                execSync(`unzip -o "${downloadPath}" -d /Applications`, { stdio: 'inherit' });
                // Add CLI to path
                execSync('sudo ln -sf /Applications/Ollama.app/Contents/Resources/ollama /usr/local/bin/ollama', { stdio: 'inherit' });
                resolve(true);
              } catch (err) {
                this.error(`Extraction failed: ${err.message}`);
                reject(err);
              }
            });
          });
        } else {
          response.pipe(file);
          file.on('finish', async () => {
            file.close();
            this.log('Extracting Ollama...');
            try {
              execSync(`unzip -o "${downloadPath}" -d /Applications`, { stdio: 'inherit' });
              execSync('sudo ln -sf /Applications/Ollama.app/Contents/Resources/ollama /usr/local/bin/ollama', { stdio: 'inherit' });
              resolve(true);
            } catch (err) {
              this.error(`Extraction failed: ${err.message}`);
              reject(err);
            }
          });
        }
      }).on('error', err => {
        fs.unlink(downloadPath, () => {});
        reject(err);
      });
    });
  }

  async installLinux() {
    this.log('Installing Ollama on Linux...');
    return new Promise((resolve, reject) => {
      const child = spawn('sh', ['-c', 'curl -fsSL https://ollama.com/install.sh | sh'], {
        stdio: 'inherit',
      });
      child.on('close', code => {
        if (code === 0) {
          resolve(true);
        } else {
          reject(new Error(`Installation script exited with code ${code}`));
        }
      });
      child.on('error', reject);
    });
  }

  async installWindows() {
    this.log('Installing Ollama on Windows...');
    const installerUrl = 'https://ollama.com/download/OllamaSetup.exe';
    const downloadPath = path.join(os.tmpdir(), 'OllamaSetup.exe');

    this.log('Please download and run the installer manually:');
    this.log(installerUrl);

    // Could automate download, but Windows installer typically needs user interaction
    return false;
  }

  async startOllama() {
    if (await this.isOllamaRunning()) {
      this.log('Ollama is already running');
      return true;
    }

    this.log('Starting Ollama server...');

    if (this.platform === 'darwin') {
      // On macOS, start the app which runs in the background
      try {
        exec('open -a Ollama');
        // Wait for server to start
        for (let i = 0; i < 30; i++) {
          await new Promise(r => setTimeout(r, 1000));
          if (await this.isOllamaRunning()) {
            this.log('Ollama server started successfully');
            return true;
          }
        }
      } catch {
        // Try CLI
        spawn('ollama', ['serve'], { detached: true, stdio: 'ignore' }).unref();
      }
    } else {
      // Linux/Windows - start serve in background
      spawn('ollama', ['serve'], { detached: true, stdio: 'ignore' }).unref();
    }

    // Wait for server
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 1000));
      if (await this.isOllamaRunning()) {
        this.log('Ollama server started successfully');
        return true;
      }
    }

    this.error('Timeout waiting for Ollama server to start');
    return false;
  }

  async pullModel(modelName) {
    this.log(`Pulling model: ${modelName}...`);
    return new Promise((resolve, reject) => {
      const child = spawn('ollama', ['pull', modelName], {
        stdio: 'inherit',
      });
      child.on('close', code => {
        if (code === 0) {
          this.log(`Model ${modelName} pulled successfully`);
          resolve(true);
        } else {
          this.error(`Failed to pull model ${modelName}`);
          resolve(false);
        }
      });
      child.on('error', err => {
        this.error(`Error pulling model: ${err.message}`);
        resolve(false);
      });
    });
  }

  async install() {
    this.log('Starting Ollama installation...');
    this.log(`Platform: ${this.platform}, Architecture: ${this.arch}`);

    // Check if already installed
    if (await this.isOllamaInstalled()) {
      this.log('Ollama is already installed');
    } else {
      // Install based on platform
      try {
        switch (this.platform) {
          case 'darwin':
            await this.installMacOS();
            break;
          case 'linux':
            await this.installLinux();
            break;
          case 'win32':
            await this.installWindows();
            break;
          default:
            this.error(`Unsupported platform: ${this.platform}`);
            return false;
        }
      } catch (err) {
        this.error(`Installation failed: ${err.message}`);
        clearStatusMarker();
        return false;
      }
    }

    // Start Ollama server
    if (!(await this.startOllama())) {
      this.error('Failed to start Ollama server');
      return false;
    }

    // Pull default models
    const pulledModels = [];
    if (!this.skipModels) {
      for (const model of this.models) {
        if (await this.pullModel(model)) {
          pulledModels.push(model);
        }
      }
    }

    // Get all installed models
    const installedModels = await this.getInstalledModels();
    writeStatusMarker(installedModels);

    this.log('Installation complete!');
    this.log(`Installed models: ${installedModels.join(', ') || 'none'}`);

    return true;
  }
}

async function ensureOllama(options = {}) {
  const installer = new OllamaInstaller(options);

  // Check if already installed and running
  if (await installer.isOllamaRunning()) {
    console.log('[OllamaInstaller] Ollama is already running');
    return true;
  }

  return installer.install();
}

async function isOllamaAvailable() {
  try {
    const response = await fetch('http://localhost:11434/api/tags');
    return response.ok;
  } catch {
    return false;
  }
}

// CLI entry point
if (require.main === module) {
  const args = process.argv.slice(2);
  const options = {
    verbose: args.includes('--verbose') || args.includes('-v'),
    skipModels: args.includes('--skip-models'),
    models: DEFAULT_MODELS,
  };

  // Parse --model arguments
  const modelIndex = args.indexOf('--model');
  if (modelIndex !== -1 && args[modelIndex + 1]) {
    options.models = [args[modelIndex + 1]];
  }

  console.log('='.repeat(50));
  console.log('  Ollama Installation');
  console.log('='.repeat(50));
  console.log();

  ensureOllama(options)
    .then(success => {
      if (success) {
        console.log();
        console.log('='.repeat(50));
        console.log('  Ollama is ready!');
        console.log('  Run: ollama run qwen3:4b-instruct');
        console.log('='.repeat(50));
        process.exit(0);
      } else {
        console.log();
        console.log('Installation failed. Please try manually:');
        console.log('  https://ollama.com/download');
        process.exit(1);
      }
    })
    .catch(err => {
      console.error('Installation error:', err);
      process.exit(1);
    });
}

module.exports = {
  OllamaInstaller,
  ensureOllama,
  isOllamaAvailable,
  DEFAULT_MODELS,
};
