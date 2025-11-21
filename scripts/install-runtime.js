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
const crypto = require('crypto');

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
   * Compute a signature for the current runtime source.
   * This lets us detect when the bundled assets change (dev vs prod builds).
   */
  computeSourceSignature(sourcePath) {
    if (!sourcePath) {
      return null;
    }

    const normalizedSource = path.resolve(sourcePath);

    const packageCandidates = [
      path.join(normalizedSource, 'package.json'),
      path.join(normalizedSource, '..', 'package.json'),
      path.join(normalizedSource, '..', 'packages', 'desktop-app', 'package.json'),
      path.join(normalizedSource, 'packages', 'desktop-app', 'package.json'),
      path.join(normalizedSource, '..', '..', 'package.json'),
      path.join(__dirname, '..', 'packages', 'desktop-app', 'package.json'),
    ]
      .map(candidate => path.resolve(candidate))
      .filter((candidate, index, array) => array.indexOf(candidate) === index);

    let version = 'unknown';
    for (const candidate of packageCandidates) {
      try {
        if (fs.existsSync(candidate)) {
          const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8'));
          if (pkg.version) {
            version = pkg.version;
            break;
          }
        }
      } catch {
        // ignore JSON / fs errors and continue to next candidate
      }
    }

    const keyFiles = [
      path.join(
        normalizedSource,
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        'api',
        'dist',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        '..',
        'packages',
        'desktop-app',
        'api',
        'dist',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        '..',
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        'app.asar.unpacked',
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(
        normalizedSource,
        'app',
        'dist',
        'standalone',
        'mcp-stdio-server.js'
      ),
      path.join(normalizedSource, 'package.json')
    ]
      .map(candidate => path.resolve(candidate))
      .filter((candidate, index, array) => array.indexOf(candidate) === index);

    let hash = null;
    for (const keyFile of keyFiles) {
      if (fs.existsSync(keyFile)) {
        try {
          const fileContents = fs.readFileSync(keyFile);
          hash = crypto.createHash('sha256').update(fileContents).digest('hex');
          break;
        } catch {
          // ignore read errors and continue
        }
      }
    }

    if (!hash) {
      return null;
    }

    return {
      sourcePath: normalizedSource,
      version,
      hash,
    };
  }

  /**
   * Read the manifest describing the currently installed runtime copy.
   */
  readInstalledManifest() {
    const manifestPath = path.join(this.targetDir, '.runtime-manifest.json');
    try {
      if (!fs.existsSync(manifestPath)) {
        return null;
      }
      const manifestContent = fs.readFileSync(manifestPath, 'utf8');
      return JSON.parse(manifestContent);
    } catch {
      return null;
    }
  }

  /**
   * Persist the manifest for the runtime copy we just installed.
   */
  writeInstalledManifest(manifest) {
    const manifestPath = path.join(this.targetDir, '.runtime-manifest.json');

    try {
      if (!fs.existsSync(this.targetDir)) {
        fs.mkdirSync(this.targetDir, { recursive: true });
      }
    } catch {
      // Ignore mkdir errors; writeFileSync will throw if still missing
    }

    try {
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            ...manifest,
            installedAt: new Date().toISOString(),
          },
          null,
          2
        )
      );
    } catch (error) {
      this.warn(`Failed to write runtime manifest: ${error.message}`);
    }
  }

  /**
   * Remove stale runtime artifacts while preserving session directories.
   */
  clearExistingRuntime() {
    const entriesToRemove = [
      'dist-electron',
      'node_modules',
      'mcp-stdio-server.js',
      '.runtime-manifest.json',
    ];

    for (const entry of entriesToRemove) {
      const targetPath = path.join(this.targetDir, entry);
      try {
        fs.rmSync(targetPath, { recursive: true, force: true });
      } catch {
        // ignore - best effort cleanup
      }
    }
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
        continue;
      }

      if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);

        // Preserve executable permissions
        const stats = fs.statSync(srcPath);
        if (stats.mode & 0o111) {
          fs.chmodSync(destPath, stats.mode);
        }
        continue;
      }

      if (entry.isSymbolicLink()) {
        try {
          const linkTarget = fs.readlinkSync(srcPath);
          try {
            const existing = fs.lstatSync(destPath);
            if (existing) {
              fs.rmSync(destPath, { recursive: true, force: true });
            }
          } catch {
            // destination missing, nothing to remove
          }
          fs.symlinkSync(linkTarget, destPath);
        } catch (linkError) {
          this.warn(
            `Failed to copy symlink ${srcPath} -> ${destPath}: ${
              linkError instanceof Error ? linkError.message : linkError
            }`
          );
        }
        continue;
      }

      if ((entry.isSocket && entry.isSocket()) || (entry.isFIFO && entry.isFIFO())) {
        this.log(`Skipping special file during runtime copy: ${srcPath}`);
        continue;
      }

      this.log(`Skipping unsupported filesystem entry during runtime copy: ${srcPath}`);
    }
  }

  /**
   * Copy all hoisted dependencies from monorepo root that might be needed by MCP server
   */
  async copyHoistedDependencies(appUnpackedSource) {
    // Try to find monorepo root node_modules
    let monorepoRoot = appUnpackedSource;
    for (let i = 0; i < 5; i++) {
      const candidate = path.join(monorepoRoot, '..', 'node_modules');
      if (fs.existsSync(candidate)) {
        monorepoRoot = path.dirname(candidate);
        break;
      }
      monorepoRoot = path.join(monorepoRoot, '..');
    }

    const monorepoNodeModules = path.join(monorepoRoot, 'node_modules');
    if (!fs.existsSync(monorepoNodeModules)) {
      this.log('⚠️ Could not find monorepo node_modules for hoisted dependencies');
      return;
    }

    const targetNodeModules = path.join(this.targetDir, 'node_modules');
    if (!fs.existsSync(targetNodeModules)) {
      fs.mkdirSync(targetNodeModules, { recursive: true });
    }

    this.log('📦 Copying all hoisted dependencies from monorepo root...');

    // Get all entries from monorepo node_modules
    const entries = fs.readdirSync(monorepoNodeModules, { withFileTypes: true });
    let copiedCount = 0;

    for (const entry of entries) {
      const sourcePath = path.join(monorepoNodeModules, entry.name);
      const targetPath = path.join(targetNodeModules, entry.name);

      // Skip if already exists in target (was already copied from desktop app)
      if (fs.existsSync(targetPath)) {
        continue;
      }

      // Skip .bin directory - it will be recreated by npm if needed
      if (entry.name === '.bin') {
        continue;
      }

      // Copy the dependency
      try {
        if (entry.isDirectory()) {
          await this.copyDirectory(sourcePath, targetPath);
          copiedCount++;
        } else if (entry.isFile() || entry.isSymbolicLink()) {
          if (entry.isSymbolicLink()) {
            const linkTarget = fs.readlinkSync(sourcePath);
            fs.symlinkSync(linkTarget, targetPath);
          } else {
            fs.copyFileSync(sourcePath, targetPath);
          }
          copiedCount++;
        }
      } catch (error) {
        this.warn(`Failed to copy hoisted dependency ${entry.name}: ${error.message}`);
      }
    }

    this.log(`✅ Copied ${copiedCount} hoisted dependencies from monorepo root`);
  }

  /**
   * Check if runtime directory contains the expected structure
   */
  hasRuntimeStructure() {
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
      // Find bundled app.asar.unpacked directory
      const appUnpackedSource = this.findAppUnpackedSource();
      if (!appUnpackedSource) {
        this.warn('app.asar.unpacked not found, skipping installation');
        return false;
      }

      const sourceSignature = this.computeSourceSignature(appUnpackedSource);
      if (!sourceSignature) {
        this.warn(
          `Unable to compute runtime signature from source ${appUnpackedSource}, skipping installation`
        );
        return false;
      }

      const installedManifest = this.readInstalledManifest();
      const hasStructure = this.hasRuntimeStructure();

      if (
        hasStructure &&
        installedManifest &&
        installedManifest.hash === sourceSignature.hash &&
        installedManifest.version === sourceSignature.version
      ) {
        this.log(`Runtime distribution already installed (version ${installedManifest.version})`);
        return true;
      }

      if (hasStructure) {
        this.log('Runtime signature mismatch, refreshing local runtime distribution');
      } else {
        this.log('Runtime files missing or incomplete, reinstalling runtime distribution');
      }

      this.log(`Installing runtime from ${sourceSignature.sourcePath}...`);
      this.log('This includes node_modules and all dependencies for MCP server');

      this.clearExistingRuntime();

      // Copy entire app.asar.unpacked directory to runtime
      await this.copyDirectory(appUnpackedSource, this.targetDir);

      // Copy hoisted dependencies from monorepo root
      await this.copyHoistedDependencies(appUnpackedSource);

      this.log(`✅ Runtime installed successfully to ${this.targetDir}`);
      this.writeInstalledManifest(sourceSignature);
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
