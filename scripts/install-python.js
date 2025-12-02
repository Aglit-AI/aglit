#!/usr/bin/env node

const { exec } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PYTHON_VERSION = '3.11.9';
const PYTHON_MAC_INSTALLER = {
  filename: `python-${PYTHON_VERSION}-macos11.pkg`,
  url: `https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-macos11.pkg`,
};

class PythonInstaller {
  constructor(options = {}) {
    this.platform = os.platform();
    this.arch = os.arch();
    this.options = {
      logPrefix: '[PythonInstaller]',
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
    if (this.platform === 'win32' && command === 'python3') {
      const possible = ['python', 'py'];
      for (const candidate of possible) {
        const check = await this.runCommand(`${candidate} --version`, { allowFail: true, quiet: true });
        if (check.code === 0) {
          return true;
        }
      }
      return false;
    }

    const check = this.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const result = await this.runCommand(check, { quiet: true, allowFail: true });
    return result.code === 0;
  }

  async getPythonCommand() {
    if (await this.commandExists('python3')) {
      return 'python3';
    }

    if (this.platform === 'win32') {
      if (await this.commandExists('python')) {
        return 'python';
      }
      if (await this.commandExists('py')) {
        return 'py -3';
      }
    }

    return null;
  }

  async isInstalled() {
    const command = await this.getPythonCommand();
    if (!command) {
      return false;
    }

    const check = await this.runCommand(`${command} --version`, { allowFail: true, quiet: true });
    return check.code === 0;
  }

  async installOnMac() {
    const downloadPath = path.join(os.tmpdir(), PYTHON_MAC_INSTALLER.filename);

    try {
      this.log(`📥 Downloading Python ${PYTHON_VERSION} installer...`);
      const downloadResult = await this.runCommand(
        `curl -L -o "${downloadPath}" "${PYTHON_MAC_INSTALLER.url}"`,
        { allowFail: true }
      );

      if (downloadResult.code !== 0) {
        this.warn('Failed to download Python installer.');
        return false;
      }

      this.log('📦 Running Python installer (will prompt for your password)...');
      // Use osascript to show native macOS admin dialog instead of sudo TTY prompt
      // This works properly when running from Electron/GUI context
      const installResult = await this.runCommand(
        `osascript -e 'do shell script "/usr/sbin/installer -pkg \\"${downloadPath}\\" -target /" with administrator privileges'`,
        { allowFail: true }
      );

      if (installResult.code === 0) {
        this.log('✅ Python installation completed.');
        return true;
      }

      this.warn('Python installer exited with a non-zero status.');
      this.warn('Install manually from https://www.python.org/downloads/macos/ if needed.');
      return false;
    } finally {
      try {
        if (fs.existsSync(downloadPath)) {
          fs.unlinkSync(downloadPath);
        }
      } catch (error) {
        // ignore cleanup errors
      }
    }
  }

  async installOnWindows() {
    if (await this.commandExists('winget')) {
      const result = await this.runCommand('winget install --id Python.Python.3 -e --source winget --accept-package-agreements --accept-source-agreements', { allowFail: true });
      if (result.code === 0) {
        return true;
      }

      const combined = `${result.stdout}\n${result.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('Python already installed via winget.');
        return true;
      }

      this.warn('winget installation failed, falling back to Chocolatey if available.');
    }

    if (await this.commandExists('choco')) {
      const result = await this.runCommand('choco install -y python', { allowFail: true });
      if (result.code === 0) {
        return true;
      }

      const combined = `${result.stdout}\n${result.stderr}`;
      if (/already installed/i.test(combined)) {
        this.log('Python already installed via Chocolatey.');
        return true;
      }
    }

    this.warn('Automatic Python installation on Windows failed. Install manually from https://www.python.org/downloads/');
    return false;
  }

  async installOnLinux() {
    const distro = this.detectLinuxDistro();
    const commands = {
      debian: 'apt-get update && apt-get install -y python3 python3-venv python3-pip',
      ubuntu: 'apt-get update && apt-get install -y python3 python3-venv python3-pip',
      fedora: 'dnf install -y python3 python3-venv python3-pip',
      centos: 'dnf install -y python3 python3-venv python3-pip',
      rhel: 'dnf install -y python3 python3-venv python3-pip',
      arch: 'pacman -S --noconfirm python python-pip'
    };

    const command = distro ? commands[distro] : null;

    if (!command) {
      this.warn('Automatic Python installation not supported on this Linux distribution. Install python3 manually.');
      return false;
    }

    if (await this.commandExists('pkexec')) {
      const pkexecCommand = `pkexec bash -lc ${JSON.stringify(command)}`;
      const result = await this.runCommand(pkexecCommand, { allowFail: true });
      if (result.code === 0) {
        return true;
      }
      this.warn('pkexec installation attempt failed; falling back to sudo.');
    }

    const sudoCommand = `sudo bash -lc ${JSON.stringify(command)}`;
    const sudoResult = await this.runCommand(sudoCommand, { allowFail: true });
    if (sudoResult.code === 0) {
      return true;
    }

    this.warn(`Automatic Python installation failed. Run manually: ${command}`);
    return false;
  }

  detectLinuxDistro() {
    if (this.platform !== 'linux') {
      return null;
    }

    try {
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
    if (await this.isInstalled()) {
      this.log('Python already available.');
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
      this.warn(`Unsupported platform: ${this.platform}-${this.arch}. Please install Python manually.`);
      return false;
    }

    if (!installed) {
      return false;
    }

    if (await this.isInstalled()) {
      this.log('Python installation confirmed.');
      return true;
    }

    this.warn('Python installation finished but python3 was not found in PATH.');
    return false;
  }
}

async function ensurePython(options = {}) {
  const installer = new PythonInstaller(options);
  return installer.install();
}

module.exports = {
  PythonInstaller,
  ensurePython,
};

if (require.main === module) {
  ensurePython()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('[PythonInstaller]', error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
