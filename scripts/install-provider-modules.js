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

const GEMINI_EXTRA_DEPENDENCIES = ['ansi-escapes', 'shell-quote', 'detect-libc', 'https-proxy-agent'];
const GEMINI_REQUIRED_PACKAGES = ['@google/gemini-cli', '@google/gemini-cli-core', 'mime'];

function hasBundledStructure(basePath) {
  if (!basePath) {
    return false;
  }

  try {
    return (
      fs.existsSync(path.join(basePath, 'app.asar')) ||
      fs.existsSync(path.join(basePath, 'app.asar.unpacked'))
    );
  } catch {
    return false;
  }
}

class ProviderModuleInstaller {
  constructor(options = {}) {
    this.options = {
      logPrefix: '[ProviderModuleInstaller]',
      ...options,
    };
    this.logPrefix = this.options.logPrefix;

    this.resourcesOverride =
      process.env.AGLIT_AI_PATH && fs.existsSync(process.env.AGLIT_AI_PATH)
        ? path.resolve(process.env.AGLIT_AI_PATH)
        : null;
    this.isBundledRuntime = Boolean(process.resourcesPath) || hasBundledStructure(this.resourcesOverride);
    const userDataOverride =
      process.env.AGLIT_USER_DATA_PATH && process.env.AGLIT_USER_DATA_PATH.trim().length > 0
        ? path.resolve(process.env.AGLIT_USER_DATA_PATH)
        : null;
    this.userDataDir = userDataOverride ?? path.join(os.homedir(), '.aglit-ai');

    // Determine app root - works in both dev and production
    this.appRoot = this.findAppRoot();
    this.targetDir = path.join(this.userDataDir, 'provider-modules');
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
    const seen = new Set();
    const addCandidate = candidatePath => {
      if (!candidatePath) {
        return;
      }
      const resolved = path.resolve(candidatePath);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        candidates.push(resolved);
      }
    };

    if (this.resourcesOverride) {
      this.log(`AGLIT_AI_PATH override detected: ${this.resourcesOverride}`);
      addCandidate(path.join(this.resourcesOverride, 'app.asar.unpacked', 'node_modules'));
      addCandidate(path.join(this.resourcesOverride, 'app', 'node_modules'));
      addCandidate(path.join(this.resourcesOverride, 'node_modules'));
    }

    // Only add resourcesPath candidates if running in Electron
    if (process.resourcesPath) {
      const basePath = path.resolve(process.resourcesPath);
      this.log(`Searching for node_modules from resourcesPath: ${basePath}`);
      // Production: app.asar.unpacked
      addCandidate(path.join(basePath, 'app.asar.unpacked', 'node_modules'));
      // Production: app directory (if not using asar)
      addCandidate(path.join(basePath, 'app', 'node_modules'));
      // Some builds place node_modules directly under Resources
      addCandidate(path.join(basePath, 'node_modules'));
    } else if (!this.resourcesOverride) {
      this.log('No process.resourcesPath or AGLIT_AI_PATH override, trying development paths');
    }

    // Development workspace root path and desktop-app workspace node_modules
    addCandidate(path.join(__dirname, '..', 'node_modules'));
    addCandidate(path.join(__dirname, '..', 'packages', 'desktop-app', 'node_modules'));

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

    // If the standard approach didn't work, try looking in pnpm .pnpm directory
    // This handles cases where pnpm symlinks might not resolve properly through require.resolve
    this.log('Standard search failed, checking pnpm .pnpm directory...');
    const pnpmCandidates = [
      path.join(__dirname, '..', 'node_modules', '.pnpm'),
      path.join(__dirname, '..', 'packages', 'desktop-app', 'node_modules', '.pnpm')
    ];

    for (const pnpmDir of pnpmCandidates) {
      if (fs.existsSync(pnpmDir)) {
        this.log(`  Checking pnpm directory: ${pnpmDir}`);
        const allPnpmDirs = fs.readdirSync(pnpmDir);

        // Find package directories that contain our required modules
        let foundAllProviders = true;
        for (const [scope, pkg] of requiredModules) {
          const expectedName = scope.replace('@', '').replace('-', '+') + '+' + pkg;
          const foundPackage = allPnpmDirs.some(dir =>
            dir.startsWith(expectedName + '@') || dir.includes(expectedName)
          );

          if (!foundPackage) {
            this.warn(`    - Module ${scope}/${pkg} NOT found in pnpm directory`);
            foundAllProviders = false;
          } else {
            this.log(`    - Module ${scope}/${pkg} found in pnpm directory`);
          }
        }

        if (foundAllProviders) {
          this.log(`✅ Found pnpm directory with providers at: ${pnpmDir}`);
          // Return the parent node_modules directory that contains the .pnpm dir
          return path.dirname(pnpmDir);
        }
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
   * Copy directory while resolving symlinks and skipping hidden files
   * This is specifically for copying node_modules from pnpm structure
   */
  async copyDirectoryResolvingSymlinks(src, dest, processedPackages = new Set()) {
    await mkdir(dest, { recursive: true });

    const entries = await readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      // Skip hidden files and directories (like .modules.yaml)
      if (entry.name.startsWith('.')) {
        continue;
      }

      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectoryResolvingSymlinks(srcPath, destPath, processedPackages);
        continue;
      }

      if (entry.isSymbolicLink()) {
        try {
          const realPath = fs.realpathSync(srcPath);
          const realStats = await stat(realPath);
          if (realStats.isDirectory()) {
            // Copy the package directory itself
            await this.copyDirectoryResolvingSymlinks(realPath, destPath, processedPackages);

            // If this is a pnpm package, also copy its dependencies
            // realPath format: .pnpm/package-name@version_.../node_modules/[scope/]package
            const pnpmMatch = realPath.match(/(.*\.pnpm\/[^/]+)\/node_modules\//);
            if (pnpmMatch) {
              const pnpmPackageDir = pnpmMatch[1];

              // Skip if we've already processed this pnpm package
              if (processedPackages.has(pnpmPackageDir)) {
                continue;
              }
              processedPackages.add(pnpmPackageDir);

              const pnpmNodeModules = path.join(pnpmPackageDir, 'node_modules');

              // Get the root destination node_modules (going up from current dest)
              const rootDestNodeModules = dest; // Already pointing to root node_modules

              // Copy all dependencies from this pnpm package's node_modules
              if (fs.existsSync(pnpmNodeModules)) {
                const depEntries = await readdir(pnpmNodeModules, { withFileTypes: true });
                for (const depEntry of depEntries) {
                  if (depEntry.name.startsWith('.')) continue;

                  const depSrc = path.join(pnpmNodeModules, depEntry.name);
                  const depDest = path.join(rootDestNodeModules, depEntry.name);

                  // Recursively copy this dependency
                  if (depEntry.isSymbolicLink() || depEntry.isDirectory()) {
                    await this.copyDirectoryResolvingSymlinks(depSrc, depDest, processedPackages);
                  }
                }
              }
            }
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

  /**
   * Find the pnpm .pnpm directory
   */
  findPnpmBase() {
    // Try multiple locations
    const candidates = [
      path.join(__dirname, '..', 'node_modules', '.pnpm'),
      path.join(__dirname, '..', 'packages', 'desktop-app', 'node_modules', '.pnpm'),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  }

  /**
   * Find Gemini's pnpm package directory
   */
  findGeminiPnpmPackage(pnpmBase, version) {
    if (!pnpmBase || !fs.existsSync(pnpmBase)) {
      return null;
    }

    try {
      const entries = fs.readdirSync(pnpmBase);

      // Look for @google+gemini-cli@{version}_...
      const geminiPattern = `@google+gemini-cli@${version}_`;
      const geminiDir = entries.find(entry => entry.startsWith(geminiPattern));

      if (geminiDir) {
        return path.join(pnpmBase, geminiDir, 'node_modules', '@google', 'gemini-cli');
      }
    } catch (error) {
      this.warn(`Error searching pnpm base: ${error.message}`);
    }

    return null;
  }

  /**
   * Recursively collect all pnpm dependencies by following symlinks
   */
  collectPnpmDependencies(packagePath, collected = new Set(), pnpmBase = null) {
    if (!fs.existsSync(packagePath)) {
      return collected;
    }

    // If this is a symlink, resolve it and track the source pnpm package
    const stats = fs.lstatSync(packagePath);
    if (stats.isSymbolicLink()) {
      const realPath = fs.realpathSync(packagePath);

      // Extract the pnpm package directory (the one containing node_modules)
      const pnpmPackageMatch = realPath.match(/(.+\/\.pnpm\/[^/]+)\/node_modules\//);
      if (pnpmPackageMatch) {
        const pnpmPackageDir = pnpmPackageMatch[1];
        if (!collected.has(pnpmPackageDir)) {
          collected.add(pnpmPackageDir);

          // Recursively collect dependencies from this package's node_modules
          const nodeModulesPath = path.join(pnpmPackageDir, 'node_modules');
          if (fs.existsSync(nodeModulesPath)) {
            this.collectNodeModulesDependencies(nodeModulesPath, collected, pnpmBase);
          }
        }
      }

      return collected;
    }

    // If this is a regular directory with node_modules, traverse it
    const nodeModulesPath = path.join(packagePath, 'node_modules');
    if (fs.existsSync(nodeModulesPath)) {
      this.collectNodeModulesDependencies(nodeModulesPath, collected, pnpmBase);
    }

    return collected;
  }

  /**
   * Collect dependencies from a node_modules directory
   */
  collectNodeModulesDependencies(nodeModulesPath, collected, pnpmBase) {
    try {
      const entries = fs.readdirSync(nodeModulesPath);

      for (const entry of entries) {
        const entryPath = path.join(nodeModulesPath, entry);

        // Handle scoped packages (@google, @anthropic, etc.)
        if (entry.startsWith('@')) {
          const scopedEntries = fs.readdirSync(entryPath);
          for (const scopedEntry of scopedEntries) {
            const scopedPath = path.join(entryPath, scopedEntry);
            this.collectPnpmDependencies(scopedPath, collected, pnpmBase);
          }
        } else {
          this.collectPnpmDependencies(entryPath, collected, pnpmBase);
        }
      }
    } catch (error) {
      // Ignore errors reading node_modules
    }
  }

  /**
   * Copy a pnpm package to destination, resolving all symlinks
   */
  async copyPnpmPackage(pnpmPackageDir, destNodeModulesPath) {
    if (!fs.existsSync(pnpmPackageDir)) {
      return;
    }

    // The pnpmPackageDir structure is: .pnpm/{encoded-name}/node_modules/{@scope}/{package}
    const nodeModulesPath = path.join(pnpmPackageDir, 'node_modules');
    if (!fs.existsSync(nodeModulesPath)) {
      return;
    }

    // Copy each package from this pnpm package's node_modules
    const entries = fs.readdirSync(nodeModulesPath);
    for (const entry of entries) {
      // Skip hidden files and .modules.yaml
      if (entry.startsWith('.')) {
        continue;
      }

      const sourcePath = path.join(nodeModulesPath, entry);
      const stats = fs.lstatSync(sourcePath);

      // Skip if not a directory or symlink
      if (!stats.isDirectory() && !stats.isSymbolicLink()) {
        continue;
      }

      if (entry.startsWith('@')) {
        // Handle scoped packages
        await mkdir(path.join(destNodeModulesPath, entry), { recursive: true });
        const scopedEntries = fs.readdirSync(sourcePath);

        for (const scopedEntry of scopedEntries) {
          const scopedSourcePath = path.join(sourcePath, scopedEntry);
          const scopedDestPath = path.join(destNodeModulesPath, entry, scopedEntry);

          // Skip if already copied
          if (fs.existsSync(scopedDestPath)) {
            continue;
          }

          // If it's a symlink, resolve and copy the real directory
          if (fs.lstatSync(scopedSourcePath).isSymbolicLink()) {
            const realPath = fs.realpathSync(scopedSourcePath);
            await this.copyDirectory(realPath, scopedDestPath);
          } else {
            await this.copyDirectory(scopedSourcePath, scopedDestPath);
          }
        }
      } else {
        // Handle regular packages
        const destPath = path.join(destNodeModulesPath, entry);

        // Skip if already copied
        if (fs.existsSync(destPath)) {
          continue;
        }

        // If it's a symlink, resolve and copy the real directory
        if (stats.isSymbolicLink()) {
          const realPath = fs.realpathSync(sourcePath);
          await this.copyDirectory(realPath, destPath);
        } else {
          await this.copyDirectory(sourcePath, destPath);
        }
      }
    }
  }

  /**
   * Install Gemini by copying from pnpm
   */
  async installGeminiFromPnpm(version, destPath) {
    // Temporarily disabled - the recursive copy approach is too complex and gets stuck
    // TODO: Revisit with a simpler approach (maybe just copy entire .pnpm and recreate symlinks)
    return false;

    // this.log('Attempting to install Gemini from pnpm dependencies...');

    // // 1. Find pnpm base
    // const pnpmBase = this.findPnpmBase();
    // if (!pnpmBase) {
    //   this.warn('pnpm .pnpm directory not found');
    //   return false;
    // }
    // this.log(`Found pnpm base: ${pnpmBase}`);

    // 2. Find Gemini's pnpm package
    const geminiPnpmPackage = this.findGeminiPnpmPackage(pnpmBase, version);
    if (!geminiPnpmPackage) {
      this.warn(`Gemini ${version} not found in pnpm store`);
      return false;
    }
    this.log(`Found Gemini in pnpm: ${geminiPnpmPackage}`);

    // 3. Get the pnpm package's node_modules directory
    // Extract the pnpm package directory (e.g., .pnpm/@google+gemini-cli@0.17.0_...)
    const match = geminiPnpmPackage.match(/(.*\.pnpm\/[^/]+)/);
    if (!match) {
      this.warn('Could not extract pnpm package directory');
      return false;
    }
    const pnpmPackageDir = match[1];
    const sourceNodeModules = path.join(pnpmPackageDir, 'node_modules');

    if (!fs.existsSync(sourceNodeModules)) {
      this.warn(`node_modules not found in pnpm package: ${sourceNodeModules}`);
      return false;
    }

    // 4. Create destination directory
    await mkdir(destPath, { recursive: true });
    const destNodeModules = path.join(destPath, 'node_modules');
    await mkdir(destNodeModules, { recursive: true });

    // 5. Recursively copy node_modules, resolving all symlinks
    this.log('Copying Gemini dependencies from pnpm (resolving symlinks)...');
    await this.copyDirectoryResolvingSymlinks(sourceNodeModules, destNodeModules);
    this.log(`✅ Copied all dependencies from pnpm`);

    // 6. Create symlink to dist
    const distSymlink = path.join(destPath, 'dist');
    if (!fs.existsSync(distSymlink)) {
      fs.symlinkSync('node_modules/@google/gemini-cli/dist', distSymlink);
    }

    // 7. Write package.json for version tracking
    const geminiCliPkgPath = path.join(destNodeModules, '@google', 'gemini-cli', 'package.json');
    if (fs.existsSync(geminiCliPkgPath)) {
      const geminiCliPkg = JSON.parse(fs.readFileSync(geminiCliPkgPath, 'utf8'));
      fs.writeFileSync(path.join(destPath, 'package.json'), JSON.stringify({
        name: '@google/gemini-cli',
        version: geminiCliPkg.version,
        description: geminiCliPkg.description,
        type: 'module'
      }, null, 2));
    }

    return true;
  }

  /**
   * Patch @google/gemini-cli-core for mime@4 compatibility
   */
  patchGeminiCore(destPath) {
    try {
      const fileUtilsPath = path.join(destPath, 'node_modules', '@google', 'gemini-cli-core', 'dist', 'src', 'utils', 'fileUtils.js');
      if (fs.existsSync(fileUtilsPath)) {
        let fileUtilsContent = fs.readFileSync(fileUtilsPath, 'utf8');
        // mime@4 exports ./lite (without .js), but gemini-cli-core imports 'mime/lite.js'
        if (fileUtilsContent.includes("from 'mime/lite.js'")) {
          fileUtilsContent = fileUtilsContent.replace("from 'mime/lite.js'", "from 'mime/lite'");
          fs.writeFileSync(fileUtilsPath, fileUtilsContent);
          this.log('✅ Patched @google/gemini-cli-core for mime@4 compatibility');
        }
      }
    } catch (patchError) {
      this.warn('Failed to patch gemini-cli-core: ' + (patchError.message || patchError));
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
      // Disabled: ensureGeminiDependencies copies wrong versions from workspace
      // await this.ensureGeminiDependencies(destPath);
      return true;
    }

    if (forceReinstall) {
      this.warn('AGLIT_FORCE_PROVIDER_REINSTALL=1 set — performing a clean Gemini reinstall');
    }

    this.removeDirectory(destPath);
    this.log(`Installing Gemini ${version}...`);

    try {
      const isDevelopment = !this.isBundledRuntime;
      if (!isDevelopment) {
        await this.copyDirectory(sourcePath, destPath);
        await this.ensureGeminiDependencies(destPath);
        this.patchGeminiCore(destPath);
        await this.writeVersionFile('gemini', version);
        this.log(`✅ Gemini ${version} installed from bundled resources`);
        return true;
      }

      // Try pnpm-based installation first (copies from working dev installation)
      const pnpmSuccess = await this.installGeminiFromPnpm(version, destPath);
      if (pnpmSuccess) {
        this.patchGeminiCore(destPath);
        await this.writeVersionFile('gemini', version);
        this.log(`✅ Gemini ${version} installed from pnpm`);
        return true;
      }

      // Fallback to npm installation
      this.warn('pnpm installation failed, falling back to npm...');
      this.removeDirectory(destPath);

      await mkdir(destPath, { recursive: true });

      // Read Gemini's package.json to get exact React version
      const geminiPkgPath = path.join(sourcePath, 'package.json');
      const geminiPkg = JSON.parse(fs.readFileSync(geminiPkgPath, 'utf8'));

      // Create package.json for isolated installation with React 19
      const pkgJson = {
        name: 'gemini-isolated',
        version: '1.0.0',
        type: 'module',
        dependencies: {
          '@google/gemini-cli': version,
          'react': geminiPkg.dependencies.react || '^19.2.0',
          'react-dom': geminiPkg.dependencies['react-dom'] || '^19.2.0'
        }
      };
      fs.writeFileSync(path.join(destPath, 'package.json'), JSON.stringify(pkgJson, null, 2));

      // Install with npm to get proper dependency resolution
      this.log('Installing Gemini dependencies with npm...');
      const { execSync } = require('child_process');
      execSync('npm install --legacy-peer-deps --loglevel=error', {
        cwd: destPath,
        stdio: 'inherit'
      });
      
      this.patchGeminiCore(destPath);

      // Create symlink to dist for expected path
      const distSymlink = path.join(destPath, 'dist');
      if (!fs.existsSync(distSymlink)) {
        fs.symlinkSync('node_modules/@google/gemini-cli/dist', distSymlink);
      }

      // Write package.json to gemini directory root for version tracking
      const geminiCliPkg = JSON.parse(fs.readFileSync(path.join(destPath, 'node_modules/@google/gemini-cli/package.json'), 'utf8'));
      fs.writeFileSync(path.join(destPath, 'package.json'), JSON.stringify({
        name: '@google/gemini-cli',
        version: geminiCliPkg.version,
        description: geminiCliPkg.description,
        type: 'module'
      }, null, 2));

      await this.writeVersionFile('gemini', version);
      this.log(`✅ Gemini ${version} installed with npm`);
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
      // In development mode, use symlink to avoid dependency issues
      const isDevelopment = !this.isBundledRuntime;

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
        const forcedSource =
          this.resolvePackageSource(forcedDep, geminiSourcePath) ||
          this.resolveWorkspacePackage(forcedDep);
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

    const httpsProxyAgentPath = path.join(
      destPath,
      'node_modules',
      'https-proxy-agent',
      'package.json'
    );
    if (fs.existsSync(httpsProxyAgentPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(httpsProxyAgentPath, 'utf8'));
        const [major] = (pkg.version || '0').split('.').map(v => parseInt(v, 10));
        if (!Number.isFinite(major) || major < 7) {
          return true;
        }
      } catch {
        return true;
      }
    }

    // If we couldn't find any minizlib package metadata, treat it as legacy so we reinstall.
    return true;
  }

  hasRequiredGeminiDependencies(destPath) {
    if (!fs.existsSync(destPath)) {
      return false;
    }

    const missingPackages = [];
    for (const pkg of GEMINI_REQUIRED_PACKAGES) {
      const packagePath = path.join(
        destPath,
        'node_modules',
        ...pkg.split('/'),
        'package.json'
      );
      if (!fs.existsSync(packagePath)) {
        missingPackages.push(pkg);
      }
    }

    if (missingPackages.length > 0) {
      this.warn(
        `Gemini install at ${destPath} is missing required packages: ${missingPackages.join(', ')}`
      );
      return false;
    }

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
