#!/usr/bin/env node

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ensureHomebrew, HomebrewInstaller } = require('./install-homebrew.js');

class PodmanInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.arch = os.arch();
    this.options = {
      autoStartMachine: true,
      logPrefix: '[PodmanInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;
    this.homebrewHelper = null;
  }

  log(message) {
    console.log(`${this.logPrefix} ${message}`);
  }

  warn(message) {
    console.warn(`${this.logPrefix} ${message}`);
  }

  error(message) {
    console.error(`${this.logPrefix} ${message}`);
  }

  runCommand(command, options = {}) {
    const { quiet = false, allowFail = false, maxBuffer = 1024 * 1024 * 50 } = options;

    return new Promise((resolve, reject) => {
      let settled = false;
      const child = exec(command, { maxBuffer }, (error, stdout = '', stderr = '') => {
        if (settled) return;
        if (error && !allowFail) {
          const message = (stderr || stdout || error.message || '').toString().trim();
          reject(new Error(message || `Command failed: ${command}`));
          settled = true;
          return;
        }

        resolve({
          stdout,
          stderr,
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        });
        settled = true;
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
        if (settled) return;
        if (allowFail) {
          resolve({ stdout: '', stderr: error.message || '', code: typeof error.code === 'number' ? error.code : 1 });
        } else {
          reject(error);
        }
        settled = true;
      });
    });
  }

  async commandExists(command) {
    if (command === 'brew' && this.platform === 'darwin') {
      const brewCandidates = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'];
      if (brewCandidates.some(candidate => fs.existsSync(candidate))) {
        return true;
      }
    }

    const check = this.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const result = await this.runCommand(check, { quiet: true, allowFail: true });
    return result.code === 0;
  }

  async isPodmanAvailable() {
    const result = await this.runCommand('podman info --format json', { quiet: true, allowFail: true });
    return result.code === 0;
  }

  async install() {
    if (await this.isPodmanAvailable()) {
      this.log('Podman already available.');
      if (this.options.autoStartMachine) {
        await this.ensureMachineRunning();
      }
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
      this.warn(`Unsupported platform: ${this.platform}-${this.arch}. Install Podman manually: https://podman.io/docs/installation`);
      return false;
    }

    if (!installed) {
      return false;
    }

    if (await this.isPodmanAvailable()) {
      if (this.options.autoStartMachine) {
        await this.ensureMachineRunning();
      }
      return true;
    }

    this.warn('Podman installation command finished but podman is still unavailable.');
    return false;
  }

  getHomebrewHelper() {
    if (!this.homebrewHelper) {
      this.homebrewHelper = new HomebrewInstaller({ logPrefix: `${this.logPrefix}:homebrew` });
    }
    return this.homebrewHelper;
  }

  async fixHomebrewPermissions() {
    const helper = this.getHomebrewHelper();
    const username = os.userInfo().username;
    const candidates = [
      path.join(os.homedir(), 'Library', 'Caches', 'Homebrew'),
      path.join(os.homedir(), 'Library', 'Logs', 'Homebrew'),
      '/opt/homebrew'
    ];

    const existing = candidates.filter(dir => fs.existsSync(dir));

    if (existing.length === 0) {
      return false;
    }

    const quoted = existing.map(dir => `"${dir.replace(/"/g, '\\"')}"`).join(' ');
    const command = `mkdir -p ${quoted} && chown -R ${username} ${quoted} && chmod -R ug+rwX ${quoted}`;

    this.log('Fixing Homebrew directory permissions...');
    const result = await helper.runWithPrivileges(command, { allowFail: true });
    if (result.code === 0) {
      this.log('Homebrew permissions repaired.');
      return true;
    }

    this.warn('Failed to repair Homebrew permissions automatically.');
    return false;
  }

  async installOnMac(options = {}) {
    const { retriedPermissions = false } = options;

    const homebrewReady = await ensureHomebrew({ logPrefix: `${this.logPrefix}:homebrew` });
    if (!homebrewReady) {
      this.warn('Homebrew setup failed or was cancelled; unable to install Podman automatically.');
      this.warn('Install Homebrew from https://brew.sh/ or install Podman manually: https://podman.io/docs/installation');
      return false;
    }

    this.log('Installing Podman via Homebrew (this may take a few minutes)...');
    const installResult = await this.runCommand('brew install podman', { allowFail: true });

    if (installResult.code !== 0) {
      const combined = `${installResult.stdout}\n${installResult.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('Podman already installed via Homebrew.');
        return true;
      }

      if (!retriedPermissions && /not writable by your user/i.test(combined)) {
        const fixed = await this.fixHomebrewPermissions();
        if (fixed) {
          this.log('Retrying Podman installation after repairing Homebrew permissions...');
          return this.installOnMac({ retriedPermissions: true });
        }
      }

      this.warn(`Homebrew installation returned code ${installResult.code}. Attempting brew upgrade...`);
      const upgradeResult = await this.runCommand('brew upgrade podman', { allowFail: true });
      if (upgradeResult.code !== 0 && !/not installed/i.test(upgradeResult.stderr)) {
        this.warn(`Homebrew upgrade failed (${upgradeResult.code}).`);
        return false;
      }
      return true;
    }

    return true;
  }

  async installOnWindows() {
    if (await this.commandExists('winget')) {
      this.log('Installing Podman via winget...');
      const result = await this.runCommand('winget install --id RedHat.Podman -e --accept-package-agreements --accept-source-agreements', {
        allowFail: true,
      });

      if (result.code === 0) {
        return true;
      }

      const combined = `${result.stdout}\n${result.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('Podman already installed via winget.');
        return true;
      }

      this.warn(`winget installation failed with code ${result.code}.`);
    } else {
      this.warn('winget not found; skipping winget-based installation.');
    }

    if (await this.commandExists('choco')) {
      this.log('Attempting Podman installation via Chocolatey...');
      const result = await this.runCommand('choco install podman-desktop -y', { allowFail: true });

      if (result.code === 0) {
        return true;
      }

      const combined = `${result.stdout}\n${result.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('Podman already installed via Chocolatey.');
        return true;
      }

      this.warn(`Chocolatey installation failed with code ${result.code}.`);
    } else {
      this.warn('Chocolatey not found; skipping Chocolatey-based installation.');
    }

    this.warn('Automatic Podman installation on Windows failed. Install manually: https://podman.io/docs/installation');
    return false;
  }

  async installOnLinux() {
    this.warn('Automatic Podman installation on Linux is not supported by this script.');
    this.warn('Use your distribution package manager (apt, dnf, pacman, etc.) following https://podman.io/docs/installation');
    return false;
  }

  parseMachineList(raw) {
    if (!raw) return [];

    const trimmed = raw.trim();
    if (!trimmed) return [];

    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed;
      }
      if (parsed && typeof parsed === 'object') {
        return [parsed];
      }
    } catch (error) {
      const machines = [];
      trimmed
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .forEach(line => {
          try {
            machines.push(JSON.parse(line));
          } catch {
            /* ignore malformed line */
          }
        });
      if (machines.length > 0) {
        return machines;
      }
    }

    return [];
  }

  async ensureMachineRunning() {
    if (!['darwin', 'win32'].includes(this.platform)) {
      return true;
    }

    let machines = [];
    const listResult = await this.runCommand('podman machine ls --format json', { quiet: true, allowFail: true });
    if (listResult.code === 0) {
      machines = this.parseMachineList(listResult.stdout);
    }

    let target = machines.find(machine => machine?.Name === 'podman-machine-default');
    if (!target && machines.length > 0) {
      target = machines[0];
    }

    if (!target) {
      this.log('No Podman machine detected. Initializing default machine (this may take a minute)...');

      const initCommands = [
        'podman machine init --name podman-machine-default --now',
        'yes | podman machine init --name podman-machine-default --now',
        'yes | podman machine init --now',
      ];

      let initialized = false;
      for (const command of initCommands) {
        const initResult = await this.runCommand(command, { allowFail: true });
        if (initResult.code === 0) {
          initialized = true;
          break;
        }

        const combined = `${initResult.stdout}\n${initResult.stderr}`;
        if (/already exists/i.test(combined)) {
          initialized = true;
          break;
        }
      }

      if (!initialized) {
        this.warn('Failed to initialize Podman machine automatically.');
        return false;
      }

      const postInit = await this.runCommand('podman machine ls --format json', { quiet: true, allowFail: true });
      if (postInit.code === 0) {
        machines = this.parseMachineList(postInit.stdout);
        target = machines.find(machine => machine?.Name === 'podman-machine-default') || machines[0];
      }
    }

    if (!target) {
      this.warn('Unable to detect Podman machine after initialization.');
      return false;
    }

    if (target.Running) {
      this.log(`Podman machine "${target.Name}" is running.`);
      return true;
    }

    this.log(`Starting Podman machine "${target.Name}"...`);
    const startResult = await this.runCommand(`podman machine start ${target.Name}`, { allowFail: true });

    if (startResult.code !== 0) {
      const combined = `${startResult.stdout}\n${startResult.stderr}`;
      if (!/already running/i.test(combined)) {
        this.warn('Failed to start Podman machine automatically.');
        return false;
      }
    }

    this.log(`Podman machine "${target.Name}" started.`);
    return true;
  }
}

async function ensurePodman(options = {}) {
  const installer = new PodmanInstaller(options);
  return installer.install();
}

module.exports = {
  PodmanInstaller,
  ensurePodman,
};

if (require.main === module) {
  ensurePodman()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[PodmanInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
