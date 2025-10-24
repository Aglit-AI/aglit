#!/usr/bin/env node

/**
 * Cross-Platform Package Manager Installer
 *
 * Installs the appropriate package manager for each platform:
 * - macOS: Homebrew
 * - Windows: winget (built-in) or Chocolatey
 * - Linux: Uses built-in (apt, dnf, pacman, etc.)
 */

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

class PackageManagerInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.arch = os.arch();
    this.options = {
      logPrefix: '[PackageManagerInstaller]',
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

  async commandExists(command) {
    const check = this.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const result = await this.runCommand(check, { quiet: true, allowFail: true });
    return result.code === 0;
  }

  // ========== macOS: Homebrew ==========

  async ensureHomebrewPath() {
    const brewPaths = ['/opt/homebrew/bin', '/usr/local/bin'];
    const currentPath = process.env.PATH || '';
    const parts = currentPath.split(':');
    let updated = false;

    brewPaths.forEach(dir => {
      if (!parts.includes(dir) && fs.existsSync(dir)) {
        parts.unshift(dir);
        updated = true;
      }
    });

    if (updated) {
      process.env.PATH = parts.join(':');
    }
  }

  async isHomebrewInstalled() {
    if (this.platform !== 'darwin') {
      return false;
    }

    const result = await this.runCommand('command -v brew', { allowFail: true, quiet: true });
    if (result.code === 0) {
      await this.ensureHomebrewPath();
      return true;
    }

    const brewPaths = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'];
    for (const brewPath of brewPaths) {
      if (fs.existsSync(brewPath)) {
        await this.ensureHomebrewPath();
        return true;
      }
    }

    return false;
  }

  async installHomebrew() {
    this.log('Installing Homebrew...');
    const installCommand =
      '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

    // On macOS, use AppleScript for admin privileges
    const tmpScript = path.join(os.tmpdir(), `install-brew-${Date.now()}.sh`);
    fs.writeFileSync(tmpScript, installCommand, 'utf8');

    try {
      const result = await this.runCommand(`bash ${tmpScript}`, { allowFail: true });

      if (result.code === 0 || (await this.isHomebrewInstalled())) {
        this.log('✅ Homebrew installed successfully');
        return true;
      }

      this.warn('Homebrew installation failed or was cancelled');
      return false;
    } finally {
      try {
        fs.unlinkSync(tmpScript);
      } catch (e) {
        /* ignore */
      }
    }
  }

  // ========== Windows: winget/Chocolatey ==========

  async isWingetAvailable() {
    if (this.platform !== 'win32') {
      return false;
    }

    // winget comes pre-installed on Windows 10 1809+ and Windows 11
    return await this.commandExists('winget');
  }

  async isChocolateyInstalled() {
    if (this.platform !== 'win32') {
      return false;
    }

    return await this.commandExists('choco');
  }

  async installChocolatey() {
    this.log('Installing Chocolatey...');
    this.log('Note: This requires running as Administrator');

    const installCommand = [
      'powershell -Command "Set-ExecutionPolicy Bypass -Scope Process -Force;',
      '[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072;',
      "iex ((New-Object System.Net.WebClient).DownloadString('https://community.chocolatey.org/install.ps1'))\"",
    ].join(' ');

    const result = await this.runCommand(installCommand, { allowFail: true });

    if (result.code === 0 || (await this.isChocolateyInstalled())) {
      this.log('✅ Chocolatey installed successfully');
      this.log('⚠️  You may need to restart your terminal');
      return true;
    }

    this.warn('Chocolatey installation failed. You may need Administrator privileges.');
    this.warn('Install manually: https://chocolatey.org/install');
    return false;
  }

  // ========== Linux: Built-in package managers ==========

  detectLinuxDistro() {
    if (this.platform !== 'linux') {
      return null;
    }

    try {
      const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
      if (/ubuntu|debian/i.test(osRelease)) return 'debian';
      if (/fedora/i.test(osRelease)) return 'fedora';
      if (/centos|rhel/i.test(osRelease)) return 'centos';
      if (/arch/i.test(osRelease)) return 'arch';
      if (/opensuse/i.test(osRelease)) return 'opensuse';
    } catch (error) {
      // ignore
    }

    return null;
  }

  async getLinuxPackageManager() {
    const distro = this.detectLinuxDistro();
    const managers = {
      debian: 'apt',
      ubuntu: 'apt',
      fedora: 'dnf',
      centos: 'dnf',
      rhel: 'dnf',
      arch: 'pacman',
      opensuse: 'zypper',
    };

    const manager = distro ? managers[distro] : null;

    if (manager && (await this.commandExists(manager))) {
      return manager;
    }

    // Fallback: try common package managers
    for (const pm of ['apt', 'dnf', 'yum', 'pacman', 'zypper']) {
      if (await this.commandExists(pm)) {
        return pm;
      }
    }

    return null;
  }

  // ========== Main Interface ==========

  async getAvailablePackageManager() {
    switch (this.platform) {
      case 'darwin':
        if (await this.isHomebrewInstalled()) {
          return { name: 'homebrew', command: 'brew', available: true };
        }
        return { name: 'homebrew', command: 'brew', available: false };

      case 'win32':
        if (await this.isWingetAvailable()) {
          return { name: 'winget', command: 'winget', available: true };
        }
        if (await this.isChocolateyInstalled()) {
          return { name: 'chocolatey', command: 'choco', available: true };
        }
        return { name: 'chocolatey', command: 'choco', available: false };

      case 'linux': {
        const pm = await this.getLinuxPackageManager();
        if (pm) {
          return { name: pm, command: pm, available: true };
        }
        return { name: 'unknown', command: null, available: false };
      }

      default:
        return { name: 'unsupported', command: null, available: false };
    }
  }

  async install() {
    const pm = await this.getAvailablePackageManager();

    if (pm.available) {
      this.log(`✅ Package manager '${pm.name}' is already available`);
      return true;
    }

    this.log(`Package manager '${pm.name}' not found, attempting installation...`);

    switch (this.platform) {
      case 'darwin':
        return await this.installHomebrew();

      case 'win32':
        if (await this.isWingetAvailable()) {
          this.log('✅ winget is available (built-in on Windows 10/11)');
          return true;
        }
        return await this.installChocolatey();

      case 'linux': {
        // Linux distros come with package managers pre-installed
        const linuxPm = await this.getLinuxPackageManager();
        if (linuxPm) {
          this.log(`✅ Using built-in package manager: ${linuxPm}`);
          return true;
        }
        this.warn('Could not detect Linux package manager');
        return false;
      }

      default:
        this.warn(`Unsupported platform: ${this.platform}`);
        return false;
    }
  }

  async installPackage(packageName) {
    const pm = await this.getAvailablePackageManager();

    if (!pm.available) {
      this.warn(`No package manager available. Run install() first.`);
      return false;
    }

    this.log(`Installing ${packageName} using ${pm.name}...`);

    let command;
    switch (pm.name) {
      case 'homebrew':
        command = `brew install ${packageName}`;
        break;
      case 'winget':
        command = `winget install ${packageName} --accept-package-agreements --accept-source-agreements`;
        break;
      case 'chocolatey':
        command = `choco install -y ${packageName}`;
        break;
      case 'apt':
        command = `sudo apt-get install -y ${packageName}`;
        break;
      case 'dnf':
      case 'yum':
        command = `sudo ${pm.command} install -y ${packageName}`;
        break;
      case 'pacman':
        command = `sudo pacman -S --noconfirm ${packageName}`;
        break;
      case 'zypper':
        command = `sudo zypper install -y ${packageName}`;
        break;
      default:
        this.warn(`Unknown package manager: ${pm.name}`);
        return false;
    }

    const result = await this.runCommand(command, { allowFail: true });

    if (result.code === 0) {
      this.log(`✅ ${packageName} installed successfully`);
      return true;
    }

    const combined = `${result.stdout}\n${result.stderr}`;
    if (/already installed/i.test(combined)) {
      this.log(`✅ ${packageName} already installed`);
      return true;
    }

    this.warn(`Failed to install ${packageName}`);
    return false;
  }
}

async function ensurePackageManager(options = {}) {
  const installer = new PackageManagerInstaller(options);
  return await installer.install();
}

async function getPackageManager(options = {}) {
  const installer = new PackageManagerInstaller(options);
  return await installer.getAvailablePackageManager();
}

module.exports = {
  PackageManagerInstaller,
  ensurePackageManager,
  getPackageManager,
};

if (require.main === module) {
  ensurePackageManager()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[PackageManagerInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
