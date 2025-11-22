#!/usr/bin/env node

/**
 * Provider Module Installer
 *
 * Copies bundled provider binaries (Claude, Codex) from the app bundle to ~/.aglit-ai/provider-modules
 * This solves translocation issues by ensuring scripts reference stable paths outside the app bundle.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { promisify } = require('util');
const { exec, spawnSync } = require('child_process');

const execAsync = promisify(exec);
const copyFile = promisify(fs.copyFile);
const mkdir = promisify(fs.mkdir);
const readdir = promisify(fs.readdir);
const stat = promisify(fs.stat);
const chmod = promisify(fs.chmod);

const GEMINI_EXTRA_DEPENDENCIES = ['ansi-escapes', 'shell-quote', 'detect-libc'];

class ProviderModuleInstaller {
  constructor(options = {}) {
    this.options = {
      logPrefix: '[ProviderModuleInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;

    // Determine app root - works in both dev and production
    this.appRoot = this.findAppRoot();
    this.targetDir = path.join(os.homedir(), '.aglit-ai', 'provider-modules');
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
   * Find the application root directory
   * In development: node_modules directory
   * In production: app.asar.unpacked/node_modules or app/node_modules
   */
  findAppRoot() {
    // Try multiple paths to find node_modules
    const candidates = [];

    // Only add resourcesPath candidates if running in Electron
    if (process.resourcesPath) {
      this.log(`Searching for node_modules from resourcesPath: ${process.resourcesPath}`);
      // Production: app.asar.unpacked
      candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules'));
      // Production: app directory (if not using asar)
      candidates.push(path.join(process.resourcesPath, 'app', 'node_modules'));
    } else {
      this.log('No process.resourcesPath, trying development paths');
    }

    // Development workspace root path and desktop-app workspace node_modules
    candidates.push(path.join(__dirname, '..', 'node_modules'));
    candidates.push(path.join(__dirname, '..', 'packages', 'desktop-app', 'node_modules'));

    const requiredModules = [
      ['@anthropic-ai', 'claude-code'],
      ['@openai', 'codex'],
      ['@google', 'gemini-cli'],
      ['@qwen-code', 'qwen-code'],
    ];

    this.log(`Checking ${candidates.length} candidates for node_modules...`);
    for (const candidate of candidates) {
      const exists = fs.existsSync(candidate);
      this.log(`  Checking: ${candidate} - exists: ${exists}`);
      if (!exists) {
        continue;
      }

      const hasAllProviders = requiredModules.every(([scope, pkg]) =>
        fs.existsSync(path.join(candidate, scope, pkg))
      );

      if (hasAllProviders) {
        this.log(`✅ Found node_modules with providers at: ${candidate}`);
        return candidate;
      }
    }

    throw new Error('Could not find node_modules directory for provider modules');
  }

  /**
   * Copy a directory recursively
   */
  async copyDirectory(src, dest) {
    await mkdir(dest, { recursive: true });

    const entries = await readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectory(srcPath, destPath);
        continue;
      }

      if (entry.isSymbolicLink()) {
        try {
          const realPath = fs.realpathSync(srcPath);
          const realStats = await stat(realPath);
          if (realStats.isDirectory()) {
            await this.copyDirectory(realPath, destPath);
          } else {
            await copyFile(realPath, destPath);
            if (realStats.mode & 0o111) {
              await chmod(destPath, realStats.mode);
            }
          }
        } catch (linkError) {
          this.warn(
            `Failed to resolve symlink ${srcPath}: ${
              linkError instanceof Error ? linkError.message : linkError
            }`
          );
        }
        continue;
      }

      await copyFile(srcPath, destPath);

      // Preserve executable permissions
      const stats = await stat(srcPath);
      if (stats.mode & 0o111) {
        await chmod(destPath, stats.mode);
      }
    }
  }

  /**
   * Check if a provider module is already installed and up-to-date
   */
  async isProviderInstalled(providerName, sourceVersion) {
    const versionFile = path.join(this.targetDir, providerName, '.version');

    if (!fs.existsSync(versionFile)) {
      return false;
    }

    try {
      const installedVersion = fs.readFileSync(versionFile, 'utf8').trim();
      return installedVersion === sourceVersion;
    } catch (error) {
      return false;
    }
  }

  /**
   * Write version file to track installed version
   */
  async writeVersionFile(providerName, version) {
    const versionFile = path.join(this.targetDir, providerName, '.version');
    await mkdir(path.dirname(versionFile), { recursive: true });
    fs.writeFileSync(versionFile, version);
  }

  /**
   * Get the version of a bundled provider from its package.json
   */
  getProviderVersion(providerPath) {
    try {
      const pkgPath = path.join(providerPath, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        return pkg.version || 'unknown';
      }
    } catch (error) {
      this.warn(`Could not read version for ${providerPath}: ${error.message}`);
    }
    return 'unknown';
  }

  /**
   * Install Claude provider module
   */
  async installClaude() {
    const sourcePath = path.join(this.appRoot, '@anthropic-ai', 'claude-code');
    const destPath = path.join(this.targetDir, 'claude');

    this.log(`Looking for Claude Code at: ${sourcePath}`);
    if (!fs.existsSync(sourcePath)) {
      this.warn(`Claude Code not found in app bundle at ${sourcePath}, skipping installation`);
      return false;
    }

    const version = this.getProviderVersion(sourcePath);

    if (await this.isProviderInstalled('claude', version)) {
      this.log(`Claude ${version} already installed`);
      return true;
    }

    this.log(`Installing Claude ${version}...`);

    try {
      await this.copyDirectory(sourcePath, destPath);
      await this.writeVersionFile('claude', version);
      this.log(`✅ Claude ${version} installed successfully`);
      return true;
    } catch (error) {
      this.error(`Failed to install Claude: ${error.message}`);
      return false;
    }
  }

  /**
   * Install Codex provider module
   */
  async installCodex() {
    const sourcePath = path.join(this.appRoot, '@openai', 'codex');
    const destPath = path.join(this.targetDir, 'codex');

    this.log(`Looking for Codex at: ${sourcePath}`);
    if (!fs.existsSync(sourcePath)) {
      this.warn(`Codex not found in app bundle at ${sourcePath}, skipping installation`);
      return false;
    }

    const version = this.getProviderVersion(sourcePath);

    if (await this.isProviderInstalled('codex', version)) {
      this.log(`Codex ${version} already installed`);
      return true;
    }

    this.log(`Installing Codex ${version}...`);

    try {
      await this.copyDirectory(sourcePath, destPath);
      await this.writeVersionFile('codex', version);
      this.log(`✅ Codex ${version} installed successfully`);
      return true;
    } catch (error) {
      this.error(`Failed to install Codex: ${error.message}`);
      return false;
    }
  }

  async installGemini() {
    const sourcePath = path.join(this.appRoot, '@google', 'gemini-cli');
    const destPath = path.join(this.targetDir, 'gemini');

    this.log(`Looking for Gemini at: ${sourcePath}`);
    if (!fs.existsSync(sourcePath)) {
      this.warn(`Gemini not found in app bundle at ${sourcePath}, skipping installation`);
      return false;
    }

    const version = this.getProviderVersion(sourcePath);
    const forceReinstall = process.env.AGLIT_FORCE_PROVIDER_REINSTALL === '1';
    const legacyInstallDetected = fs.existsSync(destPath) && this.hasLegacyGeminiDependencies(destPath);

    if (legacyInstallDetected) {
      this.warn(
        'Detected legacy Gemini dependency tree (minizlib < 3). Removing the old install and reinstalling...'
      );
    }

    if (!forceReinstall && !legacyInstallDetected && (await this.isProviderInstalled('gemini', version))) {
      this.log(`Gemini ${version} already installed`);
      await this.ensureGeminiDependencies(destPath);
      return true;
    }

    if (forceReinstall) {
      this.warn('AGLIT_FORCE_PROVIDER_REINSTALL=1 set — performing a clean Gemini reinstall');
    }

    this.removeDirectory(destPath);
    this.log(`Installing Gemini ${version}...`);

    try {
      // In development mode, use npm to create isolated installation with proper React 19
      const isDevelopment = !process.resourcesPath;

      if (isDevelopment) {
        this.log('Development mode detected - creating isolated npm installation for Gemini');
        try {
          await mkdir(destPath, { recursive: true });

          // Create package.json for isolated installation
          const pkgJson = {
            name: 'gemini-isolated',
            version: '1.0.0',
            type: 'module',
            dependencies: {
              '@google/gemini-cli': version
            }
          };
          fs.writeFileSync(path.join(destPath, 'package.json'), JSON.stringify(pkgJson, null, 2));

          // Install with npm to get proper dependency resolution
          this.log('Installing Gemini dependencies with npm...');
          const { execSync } = require('child_process');
          execSync('npm install --loglevel=error', {
            cwd: destPath,
            stdio: 'inherit'
          });

          // Create symlink to dist for expected path
          const distSymlink = path.join(destPath, 'dist');
          if (!fs.existsSync(distSymlink)) {
            fs.symlinkSync('node_modules/@google/gemini-cli/dist', distSymlink);
          }

          this.log(`✅ Gemini ${version} installed with isolated dependencies`);
          return true;
        } catch (installError) {
          this.warn(`Failed to create isolated installation: ${installError.message}`);
          this.warn('Falling back to copy method...');
        }
      }

      // Production mode or isolated install failed - copy and ensure dependencies
      await this.copyDirectory(sourcePath, destPath);
      await this.ensureGeminiDependencies(destPath);
      await this.writeVersionFile('gemini', version);
      this.log(`✅ Gemini ${version} installed successfully`);
      return true;
    } catch (error) {
      this.error(`Failed to install Gemini: ${error.message}`);
      return false;
    }
  }

  async installQwen() {
    const sourcePath = path.join(this.appRoot, '@qwen-code', 'qwen-code');
    const destPath = path.join(this.targetDir, 'qwen');

    this.log(`Looking for Qwen at: ${sourcePath}`);
    if (!fs.existsSync(sourcePath)) {
      this.warn(`Qwen not found in app bundle at ${sourcePath}, skipping installation`);
      return false;
    }

    const version = this.getProviderVersion(sourcePath);

    if (await this.isProviderInstalled('qwen', version)) {
      this.log(`Qwen ${version} already installed`);
      await this.ensureQwenDependencies(destPath);
      return true;
    }

    this.log(`Installing Qwen ${version}...`);

    try {
      // In development mode (no resourcesPath), use symlink to avoid dependency issues
      const isDevelopment = !process.resourcesPath;

      if (isDevelopment) {
        this.log('Development mode detected - using symlink for Qwen');
        try {
          this.removeDirectory(destPath);
          fs.symlinkSync(sourcePath, destPath, 'dir');
          this.log(`✅ Qwen ${version} symlinked successfully`);
          return true;
        } catch (symlinkError) {
          this.warn(`Failed to create symlink, falling back to copy: ${symlinkError.message}`);
        }
      }

      // Production mode or symlink failed - copy and ensure dependencies
      await this.copyDirectory(sourcePath, destPath);
      await this.ensureQwenDependencies(destPath);
      await this.writeVersionFile('qwen', version);
      this.log(`✅ Qwen ${version} installed successfully`);
      return true;
    } catch (error) {
      this.error(`Failed to install Qwen: ${error.message}`);
      return false;
    }
  }

  async ensureQwenDependencies(destPath) {
    try {
      const nodeModulesDir = path.join(destPath, 'node_modules');
      await mkdir(nodeModulesDir, { recursive: true });
      await this.installPackageDependency(nodeModulesDir, 'tiktoken');
    } catch (error) {
      this.warn(
        `Failed to install Qwen dependency: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  async ensureGeminiDependencies(destPath) {
    try {
      if (!this.appRoot) {
        this.warn('Cannot install Gemini dependencies: app root not found');
        return;
      }

      const nodeModulesDir = path.join(destPath, 'node_modules');
      await mkdir(nodeModulesDir, { recursive: true });

      const geminiSourcePath = path.join(this.appRoot, '@google', 'gemini-cli');
      const geminiPkgPath = path.join(geminiSourcePath, 'package.json');
      if (!fs.existsSync(geminiPkgPath)) {
        this.warn(`Gemini package manifest not found at ${geminiPkgPath}`);
        return;
      }

      const pkg = JSON.parse(fs.readFileSync(geminiPkgPath, 'utf8'));
      const baseDependencies = Object.keys({
        ...(pkg.dependencies || {}),
        ...(pkg.optionalDependencies || {}),
      });

      // For Gemini, install all dependencies flat at top level (no nesting)
      // This is required because Gemini uses ES modules with bare imports
      const visited = new Set();
      for (const depName of baseDependencies) {
        await this.installPackageTree(nodeModulesDir, depName, visited, geminiSourcePath, true);
      }

      // Install forced dependencies at top level
      for (const forcedDep of GEMINI_EXTRA_DEPENDENCIES) {
        const forcedSource = this.resolveWorkspacePackage(forcedDep);
        if (!forcedSource) {
          this.warn(`Forced Gemini dependency ${forcedDep} not found in workspace node_modules`);
          continue;
        }

        // Use installPackageDependency to install at top level without nesting
        await this.installPackageDependency(nodeModulesDir, forcedDep, forcedSource);
      }
    } catch (error) {
      this.warn(
        `Failed to install Gemini dependency: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  async installPackageDependency(targetNodeModulesDir, packageName, customSourcePath) {
    const sourcePath = customSourcePath ?? (this.appRoot ? path.join(this.appRoot, packageName) : null);
    if (!sourcePath) {
      this.warn(`Cannot install dependency ${packageName}: source path unresolved`);
      return;
    }

    if (!fs.existsSync(sourcePath)) {
      this.warn(`Dependency ${packageName} not found in app bundle at ${sourcePath}`);
      return;
    }

    const destPath = path.join(targetNodeModulesDir, packageName);
    const sourcePkgPath = path.join(sourcePath, 'package.json');
    const destPkgPath = path.join(destPath, 'package.json');

    let sourceVersion = null;
    if (fs.existsSync(sourcePkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(sourcePkgPath, 'utf8'));
        sourceVersion = pkg.version ?? null;
      } catch (error) {
        this.warn(`Failed to read version for ${packageName}: ${error instanceof Error ? error.message : error}`);
      }
    }

    if (sourceVersion && fs.existsSync(destPkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(destPkgPath, 'utf8'));
        if (pkg.version === sourceVersion) {
          this.log(`${packageName}@${sourceVersion} already installed for provider modules`);
          return;
        }
      } catch {
        // Always reinstall if destination package.json cannot be read
      }
    }

    this.log(
      `Installing dependency ${packageName}${
        sourceVersion ? `@${sourceVersion}` : ''
      } for provider modules`
    );
    await this.copyDirectory(sourcePath, destPath);
  }

  removeDirectory(targetPath) {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return;
    }

    const attemptRemove = () => {
      fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    };

    try {
      attemptRemove();
      return;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const isPermissionError = error && typeof error === 'object' && error.code === 'EPERM';

      if (isPermissionError && process.platform === 'darwin') {
        try {
          spawnSync('chflags', ['-R', 'nouchg', targetPath], { stdio: 'ignore' });
          attemptRemove();
          return;
        } catch (flagError) {
          const flagMessage =
            flagError instanceof Error ? flagError.message : String(flagError ?? 'unknown error');
          this.warn(
            `Failed to clear file flags for ${targetPath}: ${flagMessage}. Original error: ${errorMessage}`
          );
        }
      }

      this.warn(`Failed to remove ${targetPath}: ${errorMessage}`);
    }
  }

  safeRealpath(targetPath) {
    if (!targetPath) {
      return null;
    }
    try {
      return fs.realpathSync(targetPath);
    } catch {
      return null;
    }
  }

  extractPnpmBase(candidatePath) {
    if (!candidatePath) {
      return null;
    }

    const marker = `${path.sep}node_modules${path.sep}.pnpm`;
    const normalizedPath = candidatePath.replace(/\\/g, '/');
    const normalizedMarker = marker.replace(/\\/g, '/');
    const index = normalizedPath.indexOf(normalizedMarker);

    if (index === -1) {
      return null;
    }

    const prefix = normalizedPath.slice(0, index);
    return path.join(prefix, 'node_modules', '.pnpm');
  }

  resolvePackageSource(packageName, parentModulePath) {
    const searchRoots = [];
    const pushRoot = value => {
      if (value && !searchRoots.includes(value)) {
        searchRoots.push(value);
      }
    };

    if (parentModulePath) {
      pushRoot(parentModulePath);
      try {
        const realPath = fs.realpathSync(parentModulePath);
        pushRoot(realPath);
      } catch {
        // best effort - continue with provided path
      }
    }

    const visited = new Set();

    for (const root of searchRoots) {
      let currentPath = root;
      while (currentPath && !visited.has(currentPath)) {
        visited.add(currentPath);
        const candidate = path.join(currentPath, 'node_modules', packageName);
        if (fs.existsSync(candidate)) {
          return candidate;
        }

        const lastNodeModulesIndex = currentPath.lastIndexOf(
          `${path.sep}node_modules${path.sep}`
        );
        if (lastNodeModulesIndex === -1) {
          break;
        }
        currentPath = currentPath.slice(0, lastNodeModulesIndex);
      }
    }

    if (this.appRoot) {
      const appRootCandidate = path.join(this.appRoot, packageName);
      if (fs.existsSync(appRootCandidate)) {
        return appRootCandidate;
      }

      try {
        const realAppRoot = fs.realpathSync(this.appRoot);
        const realCandidate = path.join(realAppRoot, packageName);
        if (fs.existsSync(realCandidate)) {
          return realCandidate;
        }
      } catch {
        // ignore and fall through
      }
    }

    const pnpmCandidates = new Set();
    const addPnpmCandidate = candidatePath => {
      const baseDir = this.extractPnpmBase(candidatePath);
      if (baseDir) {
        pnpmCandidates.add(baseDir);
        const realBase = this.safeRealpath(baseDir);
        if (realBase) {
          pnpmCandidates.add(realBase);
        }
      }
    };

    addPnpmCandidate(parentModulePath);
    addPnpmCandidate(this.safeRealpath(parentModulePath));
    addPnpmCandidate(this.appRoot);
    addPnpmCandidate(this.safeRealpath(this.appRoot));

    for (const pnpmBase of pnpmCandidates) {
      const pnpmHoisted = path.join(pnpmBase, 'node_modules', packageName);
      if (fs.existsSync(pnpmHoisted)) {
        return pnpmHoisted;
      }
    }

    return null;
  }

  resolveWorkspacePackage(packageName) {
    const searchBases = new Set();
    if (this.appRoot) {
      searchBases.add(this.appRoot);
      const realAppRoot = this.safeRealpath(this.appRoot);
      if (realAppRoot) {
        searchBases.add(realAppRoot);
      }
    }

    searchBases.add(process.cwd());

    for (const base of searchBases) {
      try {
        const resolved = require.resolve(path.join(packageName, 'package.json'), { paths: [base] });
        if (resolved) {
          return path.dirname(resolved);
        }
      } catch {
        continue;
      }
    }

    // Search in pnpm .pnpm directory
    for (const base of searchBases) {
      const pnpmDir = path.join(base, '.pnpm');
      if (!fs.existsSync(pnpmDir)) {
        continue;
      }

      try {
        const entries = fs.readdirSync(pnpmDir);
        for (const entry of entries) {
          // pnpm stores packages as packageName@version
          if (entry.startsWith(`${packageName}@`)) {
            const candidate = path.join(pnpmDir, entry, 'node_modules', packageName);
            if (fs.existsSync(path.join(candidate, 'package.json'))) {
              return candidate;
            }
          }
        }
      } catch {
        continue;
      }
    }

    return null;
  }

  async installPackageTree(
    targetNodeModulesDir,
    packageName,
    visited,
    parentModulePath = null,
    flatInstall = false
  ) {
    if (!packageName) {
      return;
    }

    const sourcePath = typeof parentModulePath === 'boolean'
      ? this.resolvePackageSource(packageName, null)
      : (typeof flatInstall === 'string' ? flatInstall : this.resolvePackageSource(packageName, parentModulePath));

    // Handle parameter overload where flatInstall might be passed as 4th parameter
    if (typeof parentModulePath === 'boolean') {
      flatInstall = parentModulePath;
      parentModulePath = null;
    } else if (typeof flatInstall === 'string') {
      // overrideSourcePath was passed as 5th parameter
      parentModulePath = flatInstall;
      flatInstall = false;
    }

    if (!sourcePath) {
      this.warn(`Dependency ${packageName} is missing from provider bundle`);
      return;
    }

    const visitedKey = `${packageName}::${sourcePath}`;
    if (visited.has(visitedKey)) {
      return;
    }
    visited.add(visitedKey);

    await this.installPackageDependency(targetNodeModulesDir, packageName, sourcePath);

    const pkgPath = path.join(sourcePath, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      return;
    }

    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (error) {
      this.warn(
        `Failed to parse package.json for ${packageName}: ${
          error instanceof Error ? error.message : error
        }`
      );
      return;
    }

    const dependencies = Object.keys({
      ...(pkg.dependencies || {}),
      ...(pkg.optionalDependencies || {}),
    });

    if (dependencies.length === 0) {
      return;
    }

    // If flatInstall is true, install all dependencies at the top level
    // Otherwise, install them in a nested node_modules directory
    const depsTargetDir = flatInstall
      ? targetNodeModulesDir
      : path.join(targetNodeModulesDir, packageName, 'node_modules');

    if (!flatInstall) {
      await mkdir(depsTargetDir, { recursive: true });
    }

    for (const depName of dependencies) {
      await this.installPackageTree(depsTargetDir, depName, visited, sourcePath, flatInstall);
    }
  }

  hasLegacyGeminiDependencies(destPath) {
    const minizlibPaths = [
      path.join(destPath, 'node_modules', 'tar', 'node_modules', 'minizlib', 'package.json'),
      path.join(destPath, 'node_modules', 'minizlib', 'package.json'),
    ];

    for (const pkgPath of minizlibPaths) {
      if (!fs.existsSync(pkgPath)) {
        continue;
      }
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const [major] = (pkg.version || '0').split('.').map(v => parseInt(v, 10));
        if (!Number.isFinite(major) || major < 3) {
          return true;
        }
        if (pkg.type && pkg.type !== 'module') {
          return true;
        }
        return false;
      } catch {
        return true;
      }
    }

    // If we couldn't find any minizlib package metadata, treat it as legacy so we reinstall.
    return true;
  }

  /**
   * Install all provider modules
   */
  async install() {
    if (!this.appRoot) {
      throw new Error('Cannot install provider modules: app root not found');
    }
  
    this.log('🚀 Installing provider modules...');

    // Create target directory
    await mkdir(this.targetDir, { recursive: true });

    // Install all providers
    const claudeInstalled = await this.installClaude();
    const codexInstalled = await this.installCodex();
    const geminiInstalled = await this.installGemini();
    const qwenInstalled = await this.installQwen();

    if (claudeInstalled || codexInstalled || geminiInstalled || qwenInstalled) {
      this.log('🎉 Provider modules installation complete!');
      return true;
    }

    throw new Error('Required provider modules were not installed');
  }

  /**
   * Get the path to an installed provider module
   */
  getProviderPath(providerName) {
    return path.join(this.targetDir, providerName);
  }

  /**
   * Check if provider modules are available
   */
  isAvailable() {
    return fs.existsSync(this.targetDir);
  }
}

// Export for use in other scripts
async function ensureProviderModules(options = {}) {
  const installer = new ProviderModuleInstaller(options);
  return await installer.install();
}

module.exports = {
  ProviderModuleInstaller,
  ensureProviderModules,
};

// If run directly, install provider modules
if (require.main === module) {
  ensureProviderModules()
    .then(success => {
      process.exit(success ? 0 : 1);
    })
    .catch(error => {
      console.error('Fatal error:', error);
      process.exit(1);
    });
}
