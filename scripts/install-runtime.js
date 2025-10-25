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
   * Find the bundled app.asar.unpacked directory
   * This contains the entire runtime environment including node_modules
   */
  findAppUnpackedSource() {
    const candidates = [];

    // Check if running in Electron with resourcesPath
    if (process.resourcesPath) {
      this.log(`Searching for app.asar.unpacked from resourcesPath: ${process.resourcesPath}`);

      // Production path - app.asar.unpacked directory
      candidates.push(
        path.join(process.resourcesPath, 'app.asar.unpacked')
      );
    }

    // Development paths
    candidates.push(
      path.join(__dirname, '..', 'packages', 'desktop-app'),
      path.join(__dirname, '..')
    );

    this.log(`Checking ${candidates.length} candidates for app.asar.unpacked...`);
    for (const candidate of candidates) {
      this.log(`  Checking: ${candidate} - exists: ${fs.existsSync(candidate)}`);
      if (fs.existsSync(candidate)) {
        // Verify it has the critical structure
        const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
        const nodeExe = path.join(candidate, 'dist-electron', 'runtime', executableName);
        const mcpServer = path.join(candidate, 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js');

        if (fs.existsSync(nodeExe) && fs.existsSync(mcpServer)) {
          this.log(`✅ Found app.asar.unpacked at: ${candidate}`);
          return candidate;
        }
      }
    }

    this.warn('Could not find app.asar.unpacked');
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
    const nodePath = path.join(this.targetDir, 'dist-electron', 'runtime', executableName);
    const mcpServerPath = path.join(this.targetDir, 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js');
    const nodeModulesPath = path.join(this.targetDir, 'node_modules');

    return fs.existsSync(nodePath) && fs.existsSync(mcpServerPath) && fs.existsSync(nodeModulesPath);
  }

  /**
   * Install runtime distribution to stable location
   * Copies the ENTIRE app.asar.unpacked directory including node_modules
   */
  async install() {
    try {
      // Check if already installed
      if (this.isRuntimeInstalled()) {
        this.log('Runtime distribution already installed');
        return true;
      }

      // Find bundled app.asar.unpacked directory
      const appUnpackedSource = this.findAppUnpackedSource();
      if (!appUnpackedSource) {
        this.warn('app.asar.unpacked not found, skipping installation');
        return false;
      }

      this.log(`Installing runtime from ${appUnpackedSource}...`);
      this.log('This includes node_modules and all dependencies for MCP server');

      // Copy entire app.asar.unpacked directory to runtime
      await this.copyDirectory(appUnpackedSource, this.targetDir);

      this.log(`✅ Runtime installed successfully to ${this.targetDir}`);
      return true;
    } catch (error) {
      this.error(`Failed to install runtime: ${error.message}`);
      return false;
    }
  }

  /**
   * Get paths to installed runtime components
   */
  getPaths() {
    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    return {
      node: path.join(this.targetDir, 'dist-electron', 'runtime', executableName),
      mcpServer: path.join(this.targetDir, 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
      base: this.targetDir,
      nodeModules: path.join(this.targetDir, 'node_modules'),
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
