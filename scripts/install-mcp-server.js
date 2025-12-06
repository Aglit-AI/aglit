#!/usr/bin/env node

/**
 * MCP Server Installer
 *
 * Copies the MCP stdio server from the app bundle to ~/.aglit-ai/runtime/mcp-stdio-server.js
 * This solves translocation issues by ensuring the MCP server is always at a stable path.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

class MCPServerInstaller {
  constructor(options = {}) {
    this.options = {
      logPrefix: '[MCPServerInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;

    const homeRuntimeDir = path.join(os.homedir(), '.aglit-ai', 'runtime');
    this.targetPath = path.join(
      homeRuntimeDir,
      'dist-electron',
      'desktop-app',
      'standalone',
      'mcp-stdio-server.js'
    );
    this.legacyTargetPath = path.join(homeRuntimeDir, 'mcp-stdio-server.js');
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
   * Find bundled MCP stdio server
   */
  findMCPStdioServer() {
    const candidates = [];

    // Check if running in Electron with resourcesPath
    if (process.resourcesPath) {
      this.log(`Searching for MCP stdio server from resourcesPath: ${process.resourcesPath}`);
      // Production paths (where sync-runtime-scripts.js copies it to)
      candidates.push(
        path.join(process.resourcesPath, 'app.asar', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
        path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
        path.join(process.resourcesPath, 'app', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js')
      );
    }

    // Development paths
    candidates.push(
      path.join(__dirname, '..', 'packages', 'desktop-app', 'dist-electron', 'desktop-app', 'standalone', 'mcp-stdio-server.js'),
      path.join(__dirname, '..', 'packages', 'desktop-app', 'api', 'dist', 'standalone', 'mcp-stdio-server.js'),
      path.join(__dirname, '..', 'api', 'dist', 'standalone', 'mcp-stdio-server.js')
    );

    this.log(`Checking ${candidates.length} candidates for MCP stdio server...`);
    for (const candidate of candidates) {
      this.log(`  Checking: ${candidate} - exists: ${fs.existsSync(candidate)}`);
      if (fs.existsSync(candidate)) {
        this.log(`✅ Found MCP stdio server at: ${candidate}`);
        return candidate;
      }
    }

    this.warn('Could not find MCP stdio server');
    return null;
  }

  /**
   * Check if MCP server is already installed
   */
  isMCPServerInstalled() {
    return fs.existsSync(this.targetPath);
  }

  /**
   * Check if installed MCP server matches the source
   */
  isMCPServerUpToDate(sourcePath) {
    if (!this.isMCPServerInstalled()) {
      return false;
    }
    try {
      const sourceStats = fs.statSync(sourcePath);
      const targetStats = fs.statSync(this.targetPath);
      // Compare file sizes as a quick check
      if (sourceStats.size !== targetStats.size) {
        return false;
      }
      // Compare modification times - if source is newer, update
      if (sourceStats.mtimeMs > targetStats.mtimeMs) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Install MCP stdio server to stable location
   */
  async install() {
    try {
      // Find bundled MCP server first
      const sourcePath = this.findMCPStdioServer();
      if (!sourcePath) {
        this.warn('MCP stdio server not found, skipping installation');
        return false;
      }

      // Check if already up to date
      if (this.isMCPServerUpToDate(sourcePath)) {
        this.log('MCP stdio server already installed and up to date');
        return true;
      }

      this.log(`Installing MCP stdio server from ${sourcePath}...`);

      // Ensure target directory exists
      const targetDir = path.dirname(this.targetPath);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }

      // Copy MCP server to the structured runtime directory
      fs.copyFileSync(sourcePath, this.targetPath);

      // Maintain legacy location for backwards compatibility (best-effort)
      try {
        const legacyDir = path.dirname(this.legacyTargetPath);
        if (!fs.existsSync(legacyDir)) {
          fs.mkdirSync(legacyDir, { recursive: true });
        }
        fs.copyFileSync(sourcePath, this.legacyTargetPath);
      } catch (legacyError) {
        this.warn(
          `Failed to update legacy MCP path: ${
            legacyError instanceof Error ? legacyError.message : String(legacyError)
          }`
        );
      }

      this.log(`✅ MCP stdio server installed successfully to ${this.targetPath}`);
      return true;
    } catch (error) {
      this.error(`Failed to install MCP stdio server: ${error.message}`);
      return false;
    }
  }

  /**
   * Get the path to the installed MCP server
   */
  getMCPServerPath() {
    return this.targetPath;
  }
}

// Export for use in other scripts
async function ensureMCPServer(options = {}) {
  const installer = new MCPServerInstaller(options);
  return await installer.install();
}

module.exports = {
  MCPServerInstaller,
  ensureMCPServer,
};

// If run directly, install MCP server
if (require.main === module) {
  ensureMCPServer()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('Fatal error:', error);
      process.exit(1);
    });
}
