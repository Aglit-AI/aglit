#!/usr/bin/env node

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BREW_PATH_CANDIDATES = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'];

class HomebrewInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.options = {
      logPrefix: '[HomebrewInstaller]',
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

  buildAppleScript(shellCommand) {
    const wrapperCommand = `/bin/bash -lc ${JSON.stringify(shellCommand)}`;
    const appleScriptLiteral = JSON.stringify(wrapperCommand);
    return `do shell script ${appleScriptLiteral} with administrator privileges`;
  }

  async runWithPrivileges(shellCommand, options = {}) {
    const scriptContent = this.buildAppleScript(shellCommand);
    const tmpPath = path.join(
      os.tmpdir(),
      `aglit-homebrew-${Date.now()}-${Math.random().toString(36).slice(2)}.applescript`
    );

    try {
      fs.writeFileSync(tmpPath, scriptContent, 'utf8');
      return await this.runCommand(`osascript ${tmpPath}`, options);
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch (error) {
        // ignore cleanup errors
      }
    }
  }

  async runCommand(command, options = {}) {
    const { allowFail = false, quiet = false, maxBuffer = 1024 * 1024 * 50 } = options;

    return new Promise((resolve, reject) => {
      const child = exec(command, { maxBuffer }, (error, stdout = '', stderr = '') => {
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
          resolve({
            stdout: '',
            stderr: error.message || '',
            code: typeof error.code === 'number' ? error.code : 1,
          });
        } else {
          reject(error);
        }
      });
    });
  }

  async ensurePathExport() {
    const dirs = BREW_PATH_CANDIDATES.map(candidate => candidate.replace(/\/brew$/, ''));
    const currentPath = process.env.PATH || '';
    const parts = currentPath.split(':');
    let updated = false;

    dirs.forEach(dir => {
      if (!dir) return;
      if (!parts.includes(dir) && fs.existsSync(dir)) {
        parts.unshift(dir);
        updated = true;
      }
    });

    if (updated) {
      process.env.PATH = parts.join(':');
    }
  }

  async isInstalled() {
    if (this.platform !== 'darwin') {
      return false;
    }

    const result = await this.runCommand('command -v brew', { allowFail: true, quiet: true });
    if (result.code === 0) {
      await this.ensurePathExport();
      return true;
    }

    for (const candidate of BREW_PATH_CANDIDATES) {
      if (fs.existsSync(candidate)) {
        await this.ensurePathExport();
        return true;
      }
    }

    return false;
  }

  async installOnMac() {
    this.log('Requesting administrator privileges to install Homebrew…');
    const installCommand =
      '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
    const result = await this.runWithPrivileges(installCommand, { allowFail: true });

    if (result.code === 0) {
      await this.ensurePathExport();
      return true;
    }

    this.warn('Homebrew installation via AppleScript failed or was cancelled.');
    return false;
  }

  async install() {
    if (this.platform !== 'darwin') {
      this.warn('Homebrew installation is only supported on macOS.');
      return false;
    }

    if (await this.isInstalled()) {
      this.log('Homebrew already installed.');
      return true;
    }

    const installed = await this.installOnMac();
    if (installed && (await this.isInstalled())) {
      this.log('Homebrew installation completed.');
      return true;
    }

    this.warn('Unable to confirm Homebrew installation.');
    return false;
  }
}

async function ensureHomebrew(options = {}) {
  const installer = new HomebrewInstaller(options);
  return installer.install();
}

module.exports = {
  HomebrewInstaller,
  ensureHomebrew,
};

if (require.main === module) {
  ensureHomebrew()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[HomebrewInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
