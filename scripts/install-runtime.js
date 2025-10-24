#!/usr/bin/env node

/**
 * Runtime Distribution Installer
 *
 * Copies the entire runtime distribution from the app bundle to ~/.aglit-ai/runtime/
 * This includes Node executable, MCP stdio server, and all other runtime dependencies.
 * Solves translocation issues by ensuring all runtime files are at stable paths.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

class RuntimeInstaller {
  constructor(options = {}) {
    this.options = {
      logPrefix: '[RuntimeInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;

    this.targetDir = path.join(os.homedir(), '.aglit-ai', 'runtime');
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
   * Find the bundled runtime directory
   */
  findRuntimeSource() {
    const candidates = [];

    // Check if running in Electron with resourcesPath
    if (process.resourcesPath) {
      this.log(`Searching for runtime from resourcesPath: ${process.resourcesPath}`);

      // Production paths - dist-electron is copied via extraResources to Contents/Resources/dist-electron
      candidates.push(
        path.join(process.resourcesPath, 'dist-electron'),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron'),
        path.join(process.resourcesPath, 'app', 'dist-electron')
      );
    }

    // Development paths
    candidates.push(
      path.join(__dirname, '..', 'packages', 'desktop-app', 'dist-electron'),
      path.join(__dirname, '..', 'dist-electron')
    );

    this.log(`Checking ${candidates.length} candidates for runtime distribution...`);
    for (const candidate of candidates) {
      this.log(`  Checking: ${candidate} - exists: ${fs.existsSync(candidate)}`);
      if (fs.existsSync(candidate)) {
        // Verify it has the expected structure
        const runtimeSubdir = path.join(candidate, 'runtime');
        if (fs.existsSync(runtimeSubdir)) {
          this.log(`✅ Found runtime distribution at: ${candidate}`);
          return candidate;
        }
      }
    }

    this.warn('Could not find runtime distribution');
    return null;
  }

  /**
   * Copy a directory recursively
   */
  async copyDirectory(src, dest) {
    // Ensure destination exists
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }

    const entries = fs.readdirSync(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectory(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);

        // Preserve executable permissions
        const stats = fs.statSync(srcPath);
        if (stats.mode & 0o111) {
          fs.chmodSync(destPath, stats.mode);
        }
      }
    }
  }

  /**
   * Check if runtime is already installed
   */
  isRuntimeInstalled() {
    // Check if critical files exist
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const nodePath = path.join(this.targetDir, 'runtime', executableName);
    const mcpServerPath = path.join(this.targetDir, 'desktop-app', 'standalone', 'mcp-stdio-server.js');

    return fs.existsSync(nodePath) && fs.existsSync(mcpServerPath);
  }

  /**
   * Install runtime distribution to stable location
   */
  async install() {
    try {
      // Check if already installed
      if (this.isRuntimeInstalled()) {
        this.log('Runtime distribution already installed');
        return true;
      }

      // Find bundled runtime
      const sourcePath = this.findRuntimeSource();
      if (!sourcePath) {
        this.warn('Runtime distribution not found, skipping installation');
        return false;
      }

      this.log(`Installing runtime distribution from ${sourcePath}...`);

      // Ensure target directory exists
      if (!fs.existsSync(this.targetDir)) {
        fs.mkdirSync(this.targetDir, { recursive: true });
      }

      // Copy the entire dist-electron directory
      await this.copyDirectory(sourcePath, this.targetDir);

      this.log(`✅ Runtime distribution installed successfully to ${this.targetDir}`);
      return true;
    } catch (error) {
      this.error(`Failed to install runtime distribution: ${error.message}`);
      return false;
    }
  }

  /**
   * Get paths to installed runtime components
   */
  getPaths() {
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    return {
      node: path.join(this.targetDir, 'runtime', executableName),
      mcpServer: path.join(this.targetDir, 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
      base: this.targetDir,
    };
  }
}

// Export for use in other scripts
async function ensureRuntime(options = {}) {
  const installer = new RuntimeInstaller(options);
  return await installer.install();
}

module.exports = {
  RuntimeInstaller,
  ensureRuntime,
};

// If run directly, install runtime
if (require.main === module) {
  ensureRuntime()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('Fatal error:', error);
      process.exit(1);
    });
}
