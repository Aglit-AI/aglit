#!/usr/bin/env node

/**
 * FFmpeg Installation Script
 *
 * Automatically installs FFmpeg for audio/video processing
 * Required by Whisper for speech-to-text functionality
 */

const { exec } = require('child_process');
const os = require('os');

// Import Homebrew installer for macOS dependency management
let ensureHomebrew;
try {
  const homebrewInstallerPath = require('path').join(__dirname, 'install-homebrew.js');
  if (require('fs').existsSync(homebrewInstallerPath)) {
    ({ ensureHomebrew } = require(homebrewInstallerPath));
  }
} catch (error) {
  // Homebrew installer may not exist in some builds
  ensureHomebrew = null;
}

class FFmpegInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.arch = os.arch();
    this.options = {
      logPrefix: '[FFmpegInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;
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
          chunk.toString().split(/\r?\n/).filter(Boolean).forEach(line => this.log(line));
        });
      }

      if (!quiet && child.stderr) {
        child.stderr.on('data', chunk => {
          chunk.toString().split(/\r?\n/).filter(Boolean).forEach(line => this.warn(line));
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

  async commandExists(command) {
    const check = this.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const result = await this.runCommand(check, { quiet: true, allowFail: true });
    return result.code === 0;
  }

  async isInstalled() {
    const result = await this.runCommand('ffmpeg -version', { allowFail: true, quiet: true });
    return result.code === 0;
  }

  async installOnMac() {
    if (typeof ensureHomebrew === 'function') {
      const homebrewReady = await ensureHomebrew({ logPrefix: `${this.logPrefix}:homebrew` });
      if (!homebrewReady) {
        this.warn('Homebrew installation declined; unable to install FFmpeg automatically.');
        return false;
      }
    } else {
      this.warn('Homebrew helper unavailable; attempting to install FFmpeg with existing Homebrew.');
    }

    // First try to fix any existing FFmpeg issues
    this.log('🔧 Checking for existing FFmpeg installation...');
    const existingCheck = await this.runCommand('ffmpeg -version', { allowFail: true, quiet: true });
    if (existingCheck.code !== 0 && existingCheck.stderr.includes('Library not loaded')) {
      this.log('🔄 Fixing broken FFmpeg installation...');
      // Reinstall libvmaf and ffmpeg to fix dependency issues
      const fixResult = await this.runCommand('brew reinstall libvmaf ffmpeg', { allowFail: true });
      if (fixResult.code === 0) {
        return true;
      }
    }

    // Install or reinstall FFmpeg
    const result = await this.runCommand('brew install ffmpeg', { allowFail: true });
    if (result.code === 0) {
      return true;
    }

    const combined = `${result.stdout}\n${result.stderr}`;
    if (/already installed/i.test(combined)) {
      this.log('FFmpeg already installed via Homebrew.');
      return true;
    }

    this.warn('Homebrew installation of FFmpeg failed.');
    return false;
  }

  async installOnWindows() {
    // Try chocolatey first
    if (await this.commandExists('choco')) {
      const result = await this.runCommand('choco install -y ffmpeg', { allowFail: true });
      if (result.code === 0) {
        return true;
      }

      const combined = `${result.stdout}\n${result.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('FFmpeg already installed via Chocolatey.');
        return true;
      }
    }

    // Try winget
    if (await this.commandExists('winget')) {
      const result = await this.runCommand('winget install --id Gyan.FFmpeg -e --source winget', { allowFail: true });
      if (result.code === 0) {
        return true;
      }

      const combined = `${result.stdout}\n${result.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('FFmpeg already installed via winget.');
        return true;
      }
    }

    this.warn('Automatic FFmpeg installation on Windows failed.');
    this.warn('Please install FFmpeg manually from https://ffmpeg.org/download.html');
    return false;
  }

  async installOnLinux() {
    const distroCommands = {
      debian: 'apt-get update && apt-get install -y ffmpeg',
      ubuntu: 'apt-get update && apt-get install -y ffmpeg',
      fedora: 'dnf install -y ffmpeg',
      centos: 'dnf install -y ffmpeg',
      rhel: 'dnf install -y ffmpeg',
      arch: 'pacman -S --noconfirm ffmpeg'
    };

    const distro = this.detectLinuxDistro();
    const command = distro ? distroCommands[distro] : null;

    if (!command) {
      this.warn('Automatic FFmpeg installation not supported on this Linux distribution.');
      this.warn('Please install ffmpeg manually using your system package manager.');
      return false;
    }

    // Try with pkexec first
    if (await this.commandExists('pkexec')) {
      const pkexecCommand = `pkexec bash -lc ${JSON.stringify(command)}`;
      const result = await this.runCommand(pkexecCommand, { allowFail: true });
      if (result.code === 0) {
        return true;
      }
      this.warn('pkexec installation attempt failed; falling back to sudo.');
    }

    // Try with sudo
    const sudoCommand = `sudo bash -lc ${JSON.stringify(command)}`;
    const sudoResult = await this.runCommand(sudoCommand, { allowFail: true });
    if (sudoResult.code === 0) {
      return true;
    }

    this.warn(`Automatic FFmpeg installation failed. Run manually: ${command}`);
    return false;
  }

  detectLinuxDistro() {
    if (this.platform !== 'linux') {
      return null;
    }

    try {
      const fs = require('fs');
      const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
      if (/ubuntu|debian/i.test(osRelease)) {
        return 'debian';
      }
      if (/fedora/i.test(osRelease)) {
        return 'fedora';
      }
      if (/centos|rhel/i.test(osRelease)) {
        return 'centos';
      }
      if (/arch/i.test(osRelease)) {
        return 'arch';
      }
    } catch (error) {
      // ignore
    }

    return null;
  }

  async install() {
    try {
      this.log('🚀 Starting FFmpeg installation...');

      // Check if already installed and working
      if (await this.isInstalled()) {
        this.log('✅ FFmpeg is already installed and working');
        return true;
      }

      let installed = false;

      if (this.platform === 'darwin') {
        installed = await this.installOnMac();
      } else if (this.platform === 'win32') {
        installed = await this.installOnWindows();
      } else if (this.platform === 'linux') {
        installed = await this.installOnLinux();
      } else {
        this.warn(`Unsupported platform: ${this.platform}-${this.arch}. Please install FFmpeg manually.`);
        return false;
      }

      if (!installed) {
        return false;
      }

      // Verify installation
      if (await this.isInstalled()) {
        this.log('🎉 FFmpeg installation completed successfully!');
        this.log('');
        this.log('🎵 Audio processing is now available for speech-to-text');
        this.log('');
        return true;
      }

      this.warn('FFmpeg installation finished but ffmpeg was not found in PATH.');
      return false;
    } catch (error) {
      this.log(`❌ Installation failed: ${error.message}`);
      return false;
    }
  }
}

async function ensureFFmpeg(options = {}) {
  const installer = new FFmpegInstaller(options);
  return installer.install();
}

module.exports = {
  FFmpegInstaller,
  ensureFFmpeg,
};

if (require.main === module) {
  ensureFFmpeg()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[FFmpegInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}