#!/usr/bin/env node

/**
 * Node Runtime Installer
 *
 * Copies the bundled Node runtime from the app bundle to ~/.aglit-ai/runtime/node
 * This solves translocation issues by ensuring Node is always at a stable path.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Get user data path with tilde expansion support.
 * Uses AGLIT_USER_DATA_PATH env var if set, otherwise uses platform-standard paths.
 */
function getUserDataPath() {
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    return override.startsWith('~/')
      ? path.join(os.homedir(), override.slice(2))
      : override;
  }
  // Use platform-standard paths (matches Electron's app.getPath('userData'))
  const isDevMode = process.env.NODE_ENV !== 'production';
  const appName = isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI';
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName);
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName);
  }
  return path.join(os.homedir(), '.config', appName);
}

class NodeRuntimeInstaller {
  constructor(options = {}) {
    this.options = {
      logPrefix: '[NodeRuntimeInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;

    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    this.targetPath = path.join(getUserDataPath(), 'runtime', executableName);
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

  /**
   * Find the bundled Node executable
   */
  findBundledNode() {
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const candidates = [];

    // Try resourcesPath (Electron packaged app)
    if (process.resourcesPath) {
      this.log(`Searching for Node in resourcesPath: ${process.resourcesPath}`);
      candidates.push(
        path.join(process.resourcesPath, 'runtime', executableName),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'runtime', executableName),
        path.join(process.resourcesPath, '..', 'app.asar.unpacked', 'runtime', executableName),
        path.join(
          process.resourcesPath,
          'app.asar.unpacked',
          'dist-electron',
          'runtime',
          executableName
        ),
        path.join(
          process.resourcesPath,
          'app',
          'dist-electron',
          'runtime',
          executableName
        )
      );
    } else {
      this.log('No process.resourcesPath available, trying development paths');
    }

    // Try development paths
    const devPaths = [
      path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'dist-electron', 'runtime', executableName),
      path.join(__dirname, '..', '..', 'dist-electron', 'runtime', executableName),
    ];
    candidates.push(...devPaths);

    this.log(`Checking ${candidates.length} candidate paths for bundled Node...`);

    // Find first existing candidate
    for (const candidate of candidates) {
      this.log(`  Checking: ${candidate} - exists: ${fs.existsSync(candidate)}`);
      if (fs.existsSync(candidate)) {
        this.log(`✅ Found bundled Node at: ${candidate}`);
        return candidate;
      }
    }

    this.warn('No bundled Node runtime found in any candidate path');
    return null;
  }

  /**
   * Check if Node runtime is already installed and up-to-date
   */
  isNodeInstalled() {
    if (!fs.existsSync(this.targetPath)) {
      this.log(`Target path does not exist: ${this.targetPath}`);
      return false;
    }

    // Check if it's executable and working
    try {
      const { spawnSync } = require('child_process');
      const result = spawnSync(this.targetPath, ['--version'], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: 'pipe',
      });

      if (result.error) {
        this.warn(`Node at ${this.targetPath} failed to launch: ${result.error.message}`);
        return false;
      }

      const isWorking = result.status === 0 && !result.signal;
      if (isWorking) {
        this.log(`Node at ${this.targetPath} is working: ${result.stdout.trim()}`);
      } else {
        this.warn(`Node at ${this.targetPath} verification failed: status=${result.status}, signal=${result.signal}, stderr=${result.stderr}`);
      }
      return isWorking;
    } catch (error) {
      this.warn(`Failed to verify Node: ${error.message}`);
      return false;
    }
  }

  /**
   * Install Node runtime to stable location
   */
  async install() {
    try {
      // Check if already installed
      if (this.isNodeInstalled()) {
        this.log('Node runtime already installed and working');
        return true;
      }

      // Find bundled Node
      const sourcePath = this.findBundledNode();
      if (!sourcePath) {
        this.warn('Bundled Node runtime not found, skipping installation');
        return false;
      }

      this.log(`Installing Node runtime from ${sourcePath}...`);

      // Ensure target directory exists
      const targetDir = path.dirname(this.targetPath);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }

      // Clean up legacy Windows node path without extension.
      if (process.platform === 'win32') {
        const legacyPath = path.join(getUserDataPath(), 'runtime', 'node');
        if (legacyPath !== this.targetPath && fs.existsSync(legacyPath)) {
          try {
            fs.rmSync(legacyPath, { force: true });
            this.log(`Removed legacy runtime path: ${legacyPath}`);
          } catch (error) {
            this.warn(`Failed to remove legacy runtime path: ${error.message}`);
          }
        }
      }

      // Copy Node executable
      fs.copyFileSync(sourcePath, this.targetPath);

      // Set executable permissions
      fs.chmodSync(this.targetPath, 0o755);

      // Verify installation
      if (this.isNodeInstalled()) {
        this.log(`✅ Node runtime installed successfully to ${this.targetPath}`);
        return true;
      } else {
        this.error('Node runtime installation verification failed');
        return false;
      }
    } catch (error) {
      this.error(`Failed to install Node runtime: ${error.message}`);
      return false;
    }
  }

  /**
   * Get the path to the installed Node runtime
   */
  getNodePath() {
    return this.targetPath;
  }
}

// Export for use in other scripts
async function ensureNodeRuntime(options = {}) {
  const installer = new NodeRuntimeInstaller(options);
  return await installer.install();
}

module.exports = {
  NodeRuntimeInstaller,
  ensureNodeRuntime,
};

// If run directly, install Node runtime
if (require.main === module) {
  ensureNodeRuntime()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('Fatal error:', error);
      process.exit(1);
    });
}
