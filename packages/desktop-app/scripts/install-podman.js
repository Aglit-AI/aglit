#!/usr/bin/env node

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Podman releases architecture-specific installers from the main repo
const PODMAN_MAC_INSTALLER_URL_ARM64 =
  'https://github.com/containers/podman/releases/latest/download/podman-installer-macos-arm64.pkg';
const PODMAN_MAC_INSTALLER_URL_AMD64 =
  'https://github.com/containers/podman/releases/latest/download/podman-installer-macos-amd64.pkg';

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
          resolve({
            stdout: '',
            stderr: error.message || '',
            code: typeof error.code === 'number' ? error.code : 1,
          });
        } else {
          reject(error);
        }
        settled = true;
      });
    });
  }

  async commandExists(command) {
    const check = this.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const result = await this.runCommand(check, { quiet: true, allowFail: true });
    return result.code === 0;
  }

  detectLinuxDistro() {
    if (this.platform !== 'linux') {
      return null;
    }

    try {
      const osRelease = fs.readFileSync('/etc/os-release', 'utf8').toLowerCase();
      const matchId = osRelease.match(/^id=(.+)$/m);
      const idValue = matchId ? matchId[1].replace(/"/g, '') : '';
      const haystack = `${osRelease} ${idValue}`;
      if (/ubuntu|debian/.test(haystack)) return 'debian';
      if (/fedora/.test(haystack)) return 'fedora';
      if (/centos|rhel/.test(haystack)) return 'centos';
      if (/arch/.test(haystack)) return 'arch';
      if (/opensuse/.test(haystack)) return 'opensuse';
    } catch (error) {
      this.warn(`Unable to detect Linux distribution: ${error.message}`);
    }

    return null;
  }

  getLinuxInstallPlan() {
    const distro = this.detectLinuxDistro();
    switch (distro) {
      case 'debian':
        return {
          manager: 'apt',
          binary: 'apt-get',
          command: 'apt-get update && apt-get install -y podman',
        };
      case 'fedora':
      case 'centos':
        return {
          manager: 'dnf',
          binary: 'dnf',
          command: 'dnf install -y podman',
        };
      case 'arch':
        return {
          manager: 'pacman',
          binary: 'pacman',
          command: 'pacman -Sy --noconfirm podman',
        };
      case 'opensuse':
        return {
          manager: 'zypper',
          binary: 'zypper',
          command: 'zypper install -y podman',
        };
      default:
        // Fall back to trying apt if present
        return null;
    }
  }

  async runWithPrivileges(command) {
    if (await this.commandExists('pkexec')) {
      const pkexecCommand = `pkexec bash -lc ${JSON.stringify(command)}`;
      const result = await this.runCommand(pkexecCommand, { allowFail: true });
      if (result.code === 0) {
        return true;
      }
      this.warn('pkexec attempt failed, falling back to sudo.');
    }

    const sudoCommand = `sudo bash -lc ${JSON.stringify(command)}`;
    const sudoResult = await this.runCommand(sudoCommand, { allowFail: true });
    return sudoResult.code === 0;
  }

  async isPodmanAvailable() {
    const result = await this.runCommand('podman info --format json', {
      quiet: true,
      allowFail: true,
    });
    return result.code === 0;
  }

  async isPodmanInstalled() {
    // Check if podman binary exists (doesn't require machine to be running)
    return this.commandExists('podman');
  }

  async install() {
    // First check if podman binary is already installed
    const podmanInstalled = await this.isPodmanInstalled();

    if (podmanInstalled) {
      this.log('Podman binary found.');
      // If podman is installed, try to start the machine instead of reinstalling
      if (this.options.autoStartMachine) {
        const machineStarted = await this.ensureMachineRunning();
        if (machineStarted && (await this.isPodmanAvailable())) {
          this.log('Podman is available.');
          return true;
        }
      } else if (await this.isPodmanAvailable()) {
        this.log('Podman already available.');
        return true;
      }
      // Podman is installed but machine couldn't start - don't reinstall
      this.warn(
        'Podman is installed but machine could not be started. Try running: podman machine start'
      );
      return false;
    }

    // Podman is not installed - proceed with installation
    let installed = false;
    if (this.platform === 'darwin') {
      installed = await this.installOnMac();
    } else if (this.platform === 'win32') {
      installed = await this.installOnWindows();
    } else if (this.platform === 'linux') {
      installed = await this.installOnLinux();
    } else {
      this.warn(
        `Unsupported platform: ${this.platform}-${this.arch}. Install Podman manually: https://podman.io/docs/installation`
      );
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

  async installOnMac() {
    const downloadPath = path.join(os.tmpdir(), `podman-installer-${Date.now()}.pkg`);
    const installerUrl =
      this.arch === 'arm64' ? PODMAN_MAC_INSTALLER_URL_ARM64 : PODMAN_MAC_INSTALLER_URL_AMD64;

    try {
      this.log(`📥 Downloading Podman installer for macOS (${this.arch})...`);
      const downloadResult = await this.runCommand(
        `curl -L -o "${downloadPath}" "${installerUrl}"`,
        {
          allowFail: true,
        }
      );

      if (downloadResult.code !== 0) {
        this.warn('Failed to download Podman installer.');
        return false;
      }

      this.log('📦 Running Podman installer (will prompt for your password)...');
      // Use osascript to show native macOS admin dialog instead of sudo TTY prompt
      // This works properly when running from Electron/GUI context
      const installResult = await this.runCommand(
        `osascript -e 'do shell script "/usr/sbin/installer -pkg \\"${downloadPath}\\" -target /" with administrator privileges'`,
        {
          allowFail: true,
        }
      );

      if (installResult.code === 0) {
        this.log('Podman installation completed.');
        return true;
      }

      this.warn(`Podman installer exited with code ${installResult.code}.`);
      return false;
    } finally {
      try {
        if (fs.existsSync(downloadPath)) {
          fs.unlinkSync(downloadPath);
        }
      } catch (error) {
        // Ignore cleanup errors
      }
    }
  }

  async installOnWindows() {
    if (await this.commandExists('winget')) {
      this.log('Installing Podman via winget...');
      const result = await this.runCommand(
        'winget install --id RedHat.Podman -e --accept-package-agreements --accept-source-agreements',
        {
          allowFail: true,
        }
      );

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

    this.warn(
      'Automatic Podman installation on Windows failed. Install manually: https://podman.io/docs/installation'
    );
    return false;
  }

  async installOnLinux() {
    let plan = this.getLinuxInstallPlan();

    if (plan && !(await this.commandExists(plan.binary || plan.manager))) {
      plan = null;
    }

    if (!plan) {
      const fallbacks = [
        {
          manager: 'apt',
          binary: 'apt-get',
          command: 'apt-get update && apt-get install -y podman',
        },
        { manager: 'dnf', binary: 'dnf', command: 'dnf install -y podman' },
        { manager: 'pacman', binary: 'pacman', command: 'pacman -Sy --noconfirm podman' },
        { manager: 'zypper', binary: 'zypper', command: 'zypper install -y podman' },
      ];

      for (const candidate of fallbacks) {
        if (await this.commandExists(candidate.binary)) {
          plan = candidate;
          break;
        }
      }
    }

    if (!plan) {
      this.warn('Automatic Podman installation is not configured for this Linux distribution.');
      this.warn('Follow https://podman.io/docs/installation for manual steps.');
      return false;
    }

    this.log(`Attempting to install Podman using ${plan.manager}...`);
    const success = await this.runWithPrivileges(plan.command);

    if (!success) {
      this.warn(
        `Failed to install Podman via ${plan.manager}. Install manually: https://podman.io/docs/installation`
      );
      return false;
    }

    this.log('Podman installation completed.');
    return true;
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
    const listResult = await this.runCommand('podman machine ls --format json', {
      quiet: true,
      allowFail: true,
    });
    if (listResult.code === 0) {
      machines = this.parseMachineList(listResult.stdout);
    }

    let target = machines.find(machine => machine?.Name === 'podman-machine-default');
    if (!target && machines.length > 0) {
      target = machines[0];
    }

    if (!target) {
      this.log(
        'No Podman machine detected. Initializing default machine (this may take a minute)...'
      );

      const initCommands = [
        // Newer Podman versions accept NAME as positional argument.
        'podman machine init podman-machine-default --now',
        'podman machine init --now podman-machine-default',
        // Older Podman versions used --name.
        'podman machine init --name podman-machine-default --now',
        // Generic fallbacks.
        'podman machine init --now',
        'podman machine init podman-machine-default',
        'podman machine init --name podman-machine-default',
        'podman machine init',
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

      const postInit = await this.runCommand('podman machine ls --format json', {
        quiet: true,
        allowFail: true,
      });
      if (postInit.code === 0) {
        machines = this.parseMachineList(postInit.stdout);
        target =
          machines.find(machine => machine?.Name === 'podman-machine-default') || machines[0];
      }
    }

    if (!target) {
      if (this.platform === 'win32' && machines.length === 0) {
        this.warn('Unable to detect Podman machine after initialization.');
        this.warn('If Podman reports "already exists on hypervisor", repair with:');
        this.warn('  1) wsl -l -v');
        this.warn('  2) wsl --unregister podman-machine-default');
        this.warn('  3) podman machine init podman-machine-default --now');
        return false;
      }
      this.warn('Unable to detect Podman machine after initialization.');
      return false;
    }

    if (target.Running) {
      this.log(`Podman machine "${target.Name}" is running.`);
      return true;
    }

    this.log(`Starting Podman machine "${target.Name}"...`);
    const startResult = await this.runCommand(`podman machine start ${target.Name}`, {
      allowFail: true,
    });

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
