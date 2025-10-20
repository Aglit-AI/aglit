#!/usr/bin/env node

/**
 * Hammerspoon Installation Script
 *
 * Installs the Hammerspoon automation app and ensures the `hs` CLI is available.
 * Uses Homebrew on macOS and falls back to manual instructions on other platforms.
 */

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let ensureHomebrew;
try {
  const homebrewInstallerPath = path.join(__dirname, '..', 'packages', 'desktop-app', 'scripts', 'install-homebrew.js');
  if (fs.existsSync(homebrewInstallerPath)) {
    ({ ensureHomebrew } = require(homebrewInstallerPath));
  }
} catch (error) {
  ensureHomebrew = null;
}

class HammerspoonInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.options = { logPrefix: '[HammerspoonInstaller]', ...options };
    this.logPrefix = this.options.logPrefix;
  }

  log(message) {
    console.log(`${this.logPrefix} ${message}`);
  }

  warn(message) {
    console.warn(`${this.logPrefix} ${message}`);
  }

  async runCommand(command, options = {}) {
    const { allowFail = false, quiet = false, timeout = 300000, maxBuffer = 1024 * 1024 * 50 } = options;

    return new Promise((resolve, reject) => {
      const child = exec(command, { timeout, maxBuffer }, (error, stdout = '', stderr = '') => {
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
          chunk
            .toString()
            .split(/\r?\n/)
            .filter(Boolean)
            .forEach(line => this.log(line));
        });
      }

      if (!quiet && child.stderr) {
        child.stderr.on('data', chunk => {
          chunk
            .toString()
            .split(/\r?\n/)
            .filter(Boolean)
            .forEach(line => this.warn(line));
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
    const result = await this.runCommand(check, { allowFail: true, quiet: true });
    return result.code === 0;
  }

  async cliResponds(commandPath = 'hs') {
    const quotedCommand = commandPath.includes(' ')
      ? `"${commandPath.replace(/"/g, '\\"')}"`
      : commandPath;
    const result = await this.runCommand(`${quotedCommand} -c "return \"ok\""`, {
      allowFail: true,
      quiet: true,
      timeout: 10000,
    });
    return result.code === 0;
  }

  resolveCliSourceCandidates() {
    const home = os.homedir();
    return [
      '/Applications/Hammerspoon.app/Contents/Resources/extensions/hs/cli/hs',
      path.join(home, 'Applications', 'Hammerspoon.app', 'Contents/Resources/extensions/hs/cli/hs'),
    ];
  }

  resolveCliSource() {
    const candidates = this.resolveCliSourceCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  async ensureCliSymlink() {
    const source = this.resolveCliSource();
    if (!source) {
      this.warn('Unable to locate Hammerspoon CLI inside the app bundle. Launch Hammerspoon once, then retry.');
      return false;
    }

    const targetDir = path.join(os.homedir(), '.local', 'bin');
    const targetPath = path.join(targetDir, 'hs');

    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
        this.log(`📂 Created directory: ${targetDir}`);
      }

      try {
        const stats = fs.lstatSync(targetPath);
        if (stats.isSymbolicLink() || stats.isFile()) {
          fs.unlinkSync(targetPath);
        }
      } catch (error) {
        if (!(error instanceof Error) || error.code !== 'ENOENT') {
          throw error;
        }
      }

      fs.symlinkSync(source, targetPath);
      fs.chmodSync(targetPath, 0o755);
      this.log(`✅ Linked Hammerspoon CLI: ${targetPath}`);
      return true;
    } catch (error) {
      this.warn(`Failed to link Hammerspoon CLI automatically: ${error instanceof Error ? error.message : error}`);
      this.warn('You can install it manually from the Hammerspoon menu: Hammerspoon → Install Command Line Tool');
      return false;
    }
  }

  async installOnMac() {
    if (typeof ensureHomebrew === 'function') {
      const ready = await ensureHomebrew({ logPrefix: `${this.logPrefix}:homebrew` });
      if (!ready) {
        this.warn('Homebrew installation declined; unable to install Hammerspoon automatically.');
        return false;
      }
    } else {
      this.warn('Homebrew helper unavailable; attempting to install Hammerspoon with existing Homebrew.');
    }

    const result = await this.runCommand('brew install --cask hammerspoon', { allowFail: true });

    const combined = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0 && !/already installed/i.test(combined)) {
      this.warn('Homebrew installation of Hammerspoon failed.');
      return false;
    }

    if (/already installed/i.test(combined)) {
      this.log('Hammerspoon already installed via Homebrew.');
    } else {
      this.log('Hammerspoon installed via Homebrew.');
    }

    await this.ensureCliSymlink();
    return true;
  }

  async install() {
    if (this.platform !== 'darwin') {
      this.warn('Automatic Hammerspoon installation is only supported on macOS.');
      return false;
    }

    if (await this.commandExists('hs') || await this.cliResponds()) {
      this.log('Hammerspoon CLI already available.');
      return true;
    }

    const installed = await this.installOnMac();
    if (!installed) {
      return false;
    }

    // Re-check CLI availability
    if (await this.commandExists('hs') || await this.cliResponds()) {
      this.log('Hammerspoon CLI ready to use.');
      return true;
    }

    const source = this.resolveCliSource();
    if (source) {
      this.log(`Hammerspoon CLI source detected at: ${source}`);
      this.warn('The CLI may require manual installation. Open Hammerspoon and choose “Install Command Line Tool”.');
    } else {
      this.warn('Hammerspoon CLI not detected. Launch Hammerspoon once, then rerun this installer.');
    }

    return false;
  }
}

async function installHammerspoon(options = {}) {
  const installer = new HammerspoonInstaller(options);
  return installer.install();
}

module.exports = {
  HammerspoonInstaller,
  installHammerspoon,
};

if (require.main === module) {
  installHammerspoon()
    .then(success => process.exit(success ? 0 : 1))
    .catch(error => {
      console.error('[HammerspoonInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}

