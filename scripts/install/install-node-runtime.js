#!/usr/bin/env node

/**
 * Node Runtime Installer
 *
 * Copies the bundled Node runtime from the app userData runtime directory
 * This solves translocation issues by ensuring Node is always at a stable path.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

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

  getVerificationConfig() {
    const timeoutFromEnv = Number(process.env.AGLIT_NODE_RUNTIME_VERIFY_TIMEOUT_MS);
    const retriesFromEnv = Number(process.env.AGLIT_NODE_RUNTIME_VERIFY_RETRIES);

    // First launch of copied/signed binaries can be slow on some systems (Gatekeeper/cache warmup).
    const timeoutMs = Number.isFinite(timeoutFromEnv) && timeoutFromEnv > 0 ? timeoutFromEnv : 15000;
    const retries = Number.isFinite(retriesFromEnv) && retriesFromEnv >= 0 ? Math.floor(retriesFromEnv) : 2;

    return {
      timeoutMs,
      maxAttempts: retries + 1,
    };
  }

  getVerifyErrorCode(result) {
    return result?.error?.code || '';
  }

  isVerificationTimeoutResult(result) {
    if (!result) return false;
    if (this.getVerifyErrorCode(result) === 'ETIMEDOUT') return true;
    // spawnSync timeout may surface as SIGTERM with no status.
    return result.status === null && result.signal === 'SIGTERM';
  }

  verifyNodeExecutable(nodePath) {
    const { timeoutMs, maxAttempts } = this.getVerificationConfig();
    let lastResult = null;
    let lastErrorMessage = '';
    let sawTimeout = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const result = spawnSync(nodePath, ['--version'], {
        encoding: 'utf8',
        timeout: timeoutMs,
        stdio: 'pipe',
      });

      lastResult = result;
      if (this.isVerificationTimeoutResult(result)) {
        sawTimeout = true;
      }

      if (result.error) {
        lastErrorMessage = result.error.message;
        if (attempt < maxAttempts) {
          this.warn(
            `Node verification attempt ${attempt}/${maxAttempts} failed: ${result.error.message}. Retrying...`
          );
          continue;
        }
        return {
          isWorking: false,
          reason: `Node at ${nodePath} failed to launch: ${result.error.message}`,
          version: '',
          errorCode: this.getVerifyErrorCode(result),
          timedOut: sawTimeout,
        };
      }

      const isWorking = result.status === 0 && !result.signal;
      if (isWorking) {
        return {
          isWorking: true,
          reason: '',
          version: result.stdout.trim(),
        };
      }

      if (attempt < maxAttempts) {
        this.warn(
          `Node verification attempt ${attempt}/${maxAttempts} returned status=${result.status}, signal=${result.signal}. Retrying...`
        );
      }
    }

    return {
      isWorking: false,
      reason:
        lastErrorMessage ||
        `Node at ${nodePath} verification failed: status=${lastResult?.status}, signal=${lastResult?.signal}, stderr=${lastResult?.stderr}`,
      version: '',
      errorCode: this.getVerifyErrorCode(lastResult),
      timedOut: sawTimeout || this.isVerificationTimeoutResult(lastResult),
    };
  }

  hashFileSha256(filePath) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    try {
      while (true) {
        const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      fs.closeSync(fd);
    }
    return hash.digest('hex');
  }

  areFilesEquivalent(sourcePath, targetPath) {
    try {
      const sourceStats = fs.statSync(sourcePath);
      const targetStats = fs.statSync(targetPath);
      if (!sourceStats.isFile() || !targetStats.isFile()) {
        return false;
      }
      if (sourceStats.size !== targetStats.size) {
        return false;
      }
      return this.hashFileSha256(sourcePath) === this.hashFileSha256(targetPath);
    } catch {
      return false;
    }
  }

  copyNodeExecutable(sourcePath) {
    const targetDir = path.dirname(this.targetPath);
    const tempPath = path.join(targetDir, `.node-runtime-tmp-${process.pid}-${Date.now()}`);

    try {
      fs.copyFileSync(sourcePath, tempPath);
      if (process.platform !== 'win32') {
        fs.chmodSync(tempPath, 0o755);
      }

      if (fs.existsSync(this.targetPath)) {
        fs.rmSync(this.targetPath, { force: true });
      }
      fs.renameSync(tempPath, this.targetPath);
    } catch (error) {
      try {
        if (fs.existsSync(tempPath)) {
          fs.rmSync(tempPath, { force: true });
        }
      } catch {
        // Best effort cleanup.
      }
      throw error;
    }
  }

  canUseTimeoutFallback() {
    const strict = String(process.env.AGLIT_NODE_RUNTIME_STRICT_VERIFY || '').trim().toLowerCase();
    if (strict === '1' || strict === 'true') {
      return false;
    }

    const allowOverride = String(process.env.AGLIT_NODE_RUNTIME_ALLOW_TIMEOUT_FALLBACK || '')
      .trim()
      .toLowerCase();
    if (allowOverride === '1' || allowOverride === 'true') {
      return true;
    }
    if (allowOverride === '0' || allowOverride === 'false') {
      return false;
    }

    // Default to development-only timeout fallback for safer production behavior.
    return process.env.NODE_ENV !== 'production';
  }

  shouldAcceptInstallDespiteVerificationFailure(sourcePath, verification) {
    if (!verification || !verification.timedOut || !this.canUseTimeoutFallback()) {
      return false;
    }

    const sourceVerification = this.verifyNodeExecutable(sourcePath);
    if (!sourceVerification.isWorking) {
      this.warn(
        `Timeout fallback rejected because bundled Node verification failed: ${sourceVerification.reason}`
      );
      return false;
    }

    if (!this.areFilesEquivalent(sourcePath, this.targetPath)) {
      this.warn('Timeout fallback rejected because copied runtime does not match bundled runtime');
      return false;
    }

    this.warn(
      `Accepting Node runtime install after transient timeout (${verification.reason}); copied binary matches bundled runtime and source verification passed`
    );
    return true;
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
      const verification = this.verifyNodeExecutable(this.targetPath);
      if (verification.isWorking) {
        this.log(`Node at ${this.targetPath} is working: ${verification.version}`);
        return true;
      }
      this.warn(verification.reason);
      return false;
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
      this.copyNodeExecutable(sourcePath);

      // Verify installation
      const verification = this.verifyNodeExecutable(this.targetPath);
      if (verification.isWorking) {
        this.log(`✅ Node runtime installed successfully to ${this.targetPath}`);
        return true;
      }

      if (this.shouldAcceptInstallDespiteVerificationFailure(sourcePath, verification)) {
        this.log(`✅ Node runtime installed successfully to ${this.targetPath}`);
        return true;
      }

      this.error('Node runtime installation verification failed');
      return false;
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
