#!/usr/bin/env node

/**
 * FFmpeg Installation Script
 *
 * Automatically installs FFmpeg for audio/video processing
 * Required by Whisper for speech-to-text functionality
 */

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function expandHome(inputPath) {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function resolveUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return expandHome(override);
  }

  const appName = process.env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

const INSTALL_DIR = path.join(resolveUserDataPath(), 'bin');
const LEGACY_INSTALL_DIR = path.join(os.homedir(), '.aglit-ai', 'bin');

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

  getBinaryName() {
    return this.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  }

  getInstalledBinaryCandidates() {
    const binaryName = this.getBinaryName();
    return [path.join(INSTALL_DIR, binaryName), path.join(LEGACY_INSTALL_DIR, binaryName)];
  }

  prependToPathForCurrentProcess(directory) {
    const currentPath = process.env.PATH || process.env.Path || '';
    const entries = currentPath.split(path.delimiter).filter(Boolean);
    if (!entries.includes(directory)) {
      const nextPath = [directory, ...entries].join(path.delimiter);
      process.env.PATH = nextPath;
      process.env.Path = nextPath;
    }
  }

  async addToPath(directory) {
    if (this.platform === 'win32') {
      return;
    }

    const shell = process.env.SHELL || '/bin/bash';
    const isZsh = shell.includes('zsh');
    const configFile = isZsh ? '.zshrc' : '.bashrc';
    const configPath = path.join(os.homedir(), configFile);
    const entry = `export PATH="${directory}:$PATH" # Added by Aglit AI Desktop`;

    try {
      const current = await fs.promises.readFile(configPath, 'utf-8').catch(() => '');
      if (current.includes(directory)) {
        return;
      }
      await fs.promises.appendFile(configPath, `\n${entry}\n`);
      this.log(`Added ${directory} to PATH via ~/${configFile}`);
    } catch (error) {
      this.warn(`Unable to update PATH automatically: ${error.message}`);
    }
  }

  async installFromBundledBinary() {
    try {
      const candidateModules = [
        // Packaged runtime scripts (preferred, deterministic)
        path.join(__dirname, 'vendor', '@ffmpeg-installer', 'ffmpeg'),
        // Legacy packaged runtime layout (fallback)
        path.join(__dirname, 'node_modules', '@ffmpeg-installer', 'ffmpeg'),
        // Workspace/dev install
        '@ffmpeg-installer/ffmpeg',
      ];

      let ffmpegInstaller = null;
      let lastError = null;
      for (const candidate of candidateModules) {
        try {
          // eslint-disable-next-line import/no-dynamic-require, global-require
          ffmpegInstaller = require(candidate);
          if (ffmpegInstaller?.path) {
            break;
          }
        } catch (error) {
          lastError = error;
        }
      }

      if (!ffmpegInstaller?.path) {
        throw lastError || new Error('No bundled ffmpeg installer module found');
      }

      const targetPath = path.join(INSTALL_DIR, this.getBinaryName());

      await fs.promises.mkdir(INSTALL_DIR, { recursive: true });
      await fs.promises.copyFile(ffmpegInstaller.path, targetPath);
      if (this.platform !== 'win32') {
        await fs.promises.chmod(targetPath, 0o755);
      }

      this.prependToPathForCurrentProcess(INSTALL_DIR);
      await this.addToPath(INSTALL_DIR);
      this.log(`FFmpeg ${ffmpegInstaller.version} installed to ${targetPath}`);
      return true;
    } catch (error) {
      this.warn(`Bundled FFmpeg installer unavailable: ${error.message || error}`);
      return false;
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
    for (const candidatePath of this.getInstalledBinaryCandidates()) {
      if (!fs.existsSync(candidatePath)) {
        continue;
      }
      const result = await this.runCommand(`"${candidatePath}" -version`, {
        allowFail: true,
        quiet: true,
      });
      if (result.code === 0) {
        this.prependToPathForCurrentProcess(path.dirname(candidatePath));
        return true;
      }
    }

    const result = await this.runCommand('ffmpeg -version', { allowFail: true, quiet: true });
    return result.code === 0;
  }

  async installOnMac() {
    if (await this.installFromBundledBinary()) {
      return true;
    }

    this.warn(
      `Automatic FFmpeg installation failed. Download binaries from https://evermeet.cx/ffmpeg/ and place them in ${INSTALL_DIR}.`
    );
    return false;
  }

  async installOnWindows() {
    if (await this.installFromBundledBinary()) {
      return true;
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

    // Fallback to Chocolatey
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

    this.warn('Automatic FFmpeg installation on Windows failed.');
    this.warn('Please install FFmpeg manually from https://ffmpeg.org/download.html');
    return false;
  }

  async installOnLinux() {
    if (await this.installFromBundledBinary()) {
      return true;
    }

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

      this.warn(
        `FFmpeg installation finished but validation failed. Checked: ${this
          .getInstalledBinaryCandidates()
          .join(', ')} and PATH`
      );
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
