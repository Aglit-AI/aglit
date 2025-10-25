// Path utilities for dynamic path detection and MCP server configuration
import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execPath } from 'process';

function isUsableNodeBinary(candidatePath: string): boolean {
  try {
    const stats = fs.statSync(candidatePath);
    if (!stats.isFile()) {
      return false;
    }

    const { status, signal } = spawnSync(candidatePath, ['--version'], {
      encoding: 'utf8',
      timeout: 3000, // Increased from 1500ms to 3000ms for slower systems
      stdio: 'ignore',
    });

    return status === 0 && !signal;
  } catch {
    return false;
  }
}

export class PathManager {
  /**
   * Find the workspace/monorepo root by walking up the directory tree
   * Looks for a directory containing both 'packages' and 'package.json'
   */
  static findWorkspaceRoot(): string | null {
    let currentDir = process.cwd();

    let fallbackCandidate: string | null = null;

    while (currentDir !== path.dirname(currentDir)) {
      try {
        const hasPackages = fs.existsSync(path.join(currentDir, 'packages'));
        const packageJsonPath = path.join(currentDir, 'package.json');
        const hasPackageJson = fs.existsSync(packageJsonPath);

        if (hasPackages && hasPackageJson) {
          const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
          const workspacesField = packageJson.workspaces;
          const hasWorkspaces =
            Array.isArray(workspacesField) ||
            (typeof workspacesField === 'object' && workspacesField !== null);

          if (hasWorkspaces) {
            return currentDir;
          }

          if (!fallbackCandidate) {
            fallbackCandidate = currentDir;
          }
        }
      } catch (error) {
        // Continue searching if we can't read package.json
      }

      currentDir = path.dirname(currentDir);
    }

    return fallbackCandidate;
  }

  /**
   * Get the app installation path based on the current execution environment
   * Works across development, bundled app, and custom installation scenarios
   */
  static getAppInstallationPath(): string {
    const overridePath = process.env.AGLIT_AI_PATH;
    if (overridePath) {
      const resolvedOverride = path.resolve(overridePath);

      const overrideExists = fs.existsSync(resolvedOverride);
      const hasStandaloneServer =
        overrideExists &&
        (fs.existsSync(
          path.join(
            resolvedOverride,
            'packages',
            'api',
            'dist',
            'standalone',
            'mcp-stdio-server.js'
          )
        ) ||
          fs.existsSync(
            path.join(
              resolvedOverride,
              'node_modules',
              '@aglit-ai',
              'api',
              'dist',
              'standalone',
              'mcp-stdio-server.js'
            )
          ) ||
          fs.existsSync(
            path.join(
              resolvedOverride,
              'app.asar',
              'node_modules',
              '@aglit-ai',
              'api',
              'dist',
              'standalone',
              'mcp-stdio-server.js'
            )
          ));

      if (overrideExists && hasStandaloneServer) {
        return resolvedOverride;
      }

      const reason = overrideExists
        ? 'missing built MCP standalone server under packages/api or node_modules'
        : 'directory not found';

      // console.warn(`⚠️ [PathManager] Ignoring AGLIT_AI_PATH override (${resolvedOverride}) – ${reason}. Falling back to auto-detection.`);
    }

    // Check if we're in development mode FIRST - HIGHEST PRIORITY
    if (process.env.NODE_ENV === 'development') {
      const workspaceRoot = this.findWorkspaceRoot();
      if (workspaceRoot) {
        return workspaceRoot;
      }

      return process.cwd();
    }

    // Check if we're running in an Electron app bundle (production)
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = execPath.split('.app/Contents/')[0] + '.app';
      const resourcesPath = path.join(appBundlePath, 'Contents/Resources');
      return resourcesPath;
    }

    // Fallback to current working directory
    return process.cwd();
  }

  /**
   * Get the user data directory that all agents should use for storage.
   * Always resolves to the ~/.aglit-ai folder regardless of execution context.
   * Ensures the directory exists to avoid race conditions for first-run setups.
   */
  static getUserDataPath(): string {
    const override = process.env.AGLIT_USER_DATA_PATH;

    const homeDir = override ? '' : os.homedir();
    const basePath = override ? override : path.join(homeDir, '.aglit-ai');

    try {
      if (!fs.existsSync(basePath)) {
        fs.mkdirSync(basePath, { recursive: true });
        console.log(`🗄️ [PathManager] Created user data directory: ${basePath}`);
      }
    } catch (error) {
      console.warn(`⚠️ [PathManager] Failed to ensure user data directory ${basePath}:`, error);
    }

    return basePath;
  }

  /**
   * Get the full path to the MCP standalone server
   * ALWAYS returns an absolute path that works regardless of cwd
   */
  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();
    const workspaceRoot = this.findWorkspaceRoot();
    const overridePath = process.env.AGLIT_AI_PATH ? path.resolve(process.env.AGLIT_AI_PATH) : null;

    const baseCandidates = new Set<string>();
    if (appPath) {
      baseCandidates.add(appPath);
    }
    if (workspaceRoot) {
      baseCandidates.add(workspaceRoot);
    }
    if (overridePath) {
      baseCandidates.add(overridePath);
    }

    // Current working directory can be useful when running via scripts
    baseCandidates.add(process.cwd());
    const userDataRuntimeDir = path.join(this.getUserDataPath(), 'runtime');

    const candidatePaths: string[] = [];

    // Prioritize user data runtime copy for stability across App Translocation
    // The entire app.asar.unpacked directory is copied to ~/.aglit-ai/runtime/
    candidatePaths.push(
      path.join(
        userDataRuntimeDir,
        'dist-electron',
        'desktop-app',
        'standalone',
        'mcp-stdio-server.js'
      )
    );

    for (const basePath of baseCandidates) {
      candidatePaths.push(
        path.join(basePath, 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js'),
        path.join(basePath, 'dist/standalone/mcp-stdio-server.js'),
        path.join(basePath, 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
        path.join(
          basePath,
          'app.asar/node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'
        ),
        path.join(basePath, 'app.asar/dist/standalone/mcp-stdio-server.js'),
        path.join(basePath, 'app.asar.unpacked/dist/standalone/mcp-stdio-server.js'),
        path.join(
          basePath,
          'app.asar.unpacked/dist-electron/desktop-app/standalone/mcp-stdio-server.js'
        ),
        path.join(basePath, 'app/dist/standalone/mcp-stdio-server.js')
      );
    }

    // Ensure legacy relative paths remain as final fallbacks
    candidatePaths.push(
      path.resolve('packages/desktop-app/api/dist/standalone/mcp-stdio-server.js'),
      path.resolve('dist/standalone/mcp-stdio-server.js')
    );

    const uniqueCandidates = candidatePaths.filter(
      (candidate, index) => candidatePaths.indexOf(candidate) === index
    );

    // Try each candidate path and return the first one that exists
    try {
      for (const candidatePath of uniqueCandidates) {
        if (fs.existsSync(candidatePath)) {
          // Resolve to absolute path to ensure it works from any cwd
          return path.resolve(candidatePath);
        }
      }
    } catch (error) {
      // Silent fallback
    }

    const fallbackPath = uniqueCandidates[0]
      ? path.resolve(uniqueCandidates[0])
      : path.resolve('packages/desktop-app/api/dist/standalone/mcp-stdio-server.js');

    console.warn(
      `⚠️ [PathManager] Unable to locate MCP standalone server. Falling back to default path: ${fallbackPath}`
    );

    return fallbackPath;
  }

  /**
   * Get the relative path to the MCP standalone server for Claude Desktop configuration
   * This works from the AGLIT_AI_PATH working directory in both development and production
   */
  static getMCPStandaloneRelativePath(): string {
    const cwd = process.cwd();

    // Check if we're in development environment
    if (process.env.NODE_ENV === 'development' || this.findWorkspaceRoot() !== null) {
      // If running from desktop-app package directory
      if (cwd.includes('/packages/desktop-app')) {
        const relativePath = 'api/dist/standalone/mcp-stdio-server.js';
        console.log(
          '🔍 [Path Detection] Using desktop-app relative MCP path for Claude Desktop:',
          relativePath
        );
        return relativePath;
      }

      // If running from monorepo root
      const relativePath = 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';
      console.log(
        '🔍 [Path Detection] Using monorepo root relative MCP path for Claude Desktop:',
        relativePath
      );
      return relativePath;
    }

    // For production environments
    const relativePath = 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';
    console.log(
      '🔍 [Path Detection] Using production relative MCP path for Claude Desktop:',
      relativePath
    );
    return relativePath;
  }

  /**
   * Get the path to the appropriate Node.js executable
   *
   * This method ensures version consistency between Electron app and CLI by:
   * 1. Looking for bundled Node.js (dist-electron/runtime/node) first
   * 2. This bundled node matches Electron's Node version (v22, MODULE_VERSION 127)
   * 3. All native addons are built for this version via electron-rebuild
   * 4. Both Electron and CLI use the same native build, avoiding version mismatches
   *
   * When in Electron context and bundled node not found, falls back to system node
   */
  static getNodeExecutablePath(): string {
    const override = process.env.AGLIT_NODE_PATH;
    if (override) {
      const resolvedOverride = path.resolve(override);
      if (fs.existsSync(resolvedOverride) && isUsableNodeBinary(resolvedOverride)) {
        return resolvedOverride;
      }
    }

    const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
    const candidates = new Set<string>();

    // HIGHEST PRIORITY: Check ~/.aglit-ai/runtime/dist-electron/runtime/node first
    // This solves translocation issues by using a stable path outside the app bundle
    // The entire app.asar.unpacked directory is copied to ~/.aglit-ai/runtime/
    const userDataPath = this.getUserDataPath();
    const stableNodePath = path.join(
      userDataPath,
      'runtime',
      'dist-electron',
      'runtime',
      executableName
    );
    console.log(
      `[PathManager] Checking stable Node path: ${stableNodePath}, exists: ${fs.existsSync(stableNodePath)}`
    );
    candidates.add(stableNodePath);

    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) {
      candidates.add(path.join(resourcesPath, 'runtime', executableName));
      candidates.add(path.join(resourcesPath, 'app.asar.unpacked', 'runtime', executableName));

      // macOS packaged apps sometimes mount app.asar.unpacked next to Resources
      if (process.platform === 'darwin') {
        candidates.add(
          path.join(resourcesPath, '..', 'app.asar.unpacked', 'runtime', executableName)
        );
      }
    }

    const appPath = this.getAppInstallationPath();
    candidates.add(path.join(appPath, 'runtime', executableName));
    candidates.add(path.join(appPath, 'dist-electron', 'runtime', executableName));

    const workspaceRoot = this.findWorkspaceRoot();
    if (workspaceRoot) {
      candidates.add(
        path.join(
          workspaceRoot,
          'packages',
          'desktop-app',
          'dist-electron',
          'runtime',
          executableName
        )
      );
    }

    for (const candidate of candidates) {
      try {
        const exists = fs.existsSync(candidate);

        // For the stable runtime path, trust it if it exists and has exec permissions
        // This avoids timeout issues with isUsableNodeBinary on slower systems
        const isStablePath = candidate.includes('.aglit-ai/runtime');
        if (exists && isStablePath) {
          try {
            const stats = fs.statSync(candidate);
            // Check if executable bit is set
            if (stats.mode & 0o111) {
              console.log(
                `[PathManager] ✅ Selected stable Node executable (trusted): ${candidate}`
              );
              return candidate;
            }
          } catch {
            // If stat fails, fall through to normal check
          }
        }

        const isUsable = exists ? isUsableNodeBinary(candidate) : false;
        console.log(
          `[PathManager] Candidate: ${candidate}, exists: ${exists}, usable: ${isUsable}`
        );
        if (exists && isUsable) {
          console.log(`[PathManager] ✅ Selected Node executable: ${candidate}`);
          return candidate;
        }
      } catch (error) {
        console.log(
          `[PathManager] Error checking candidate ${candidate}: ${error instanceof Error ? error.message : error}`
        );
        // Ignore permission/IO errors and continue to next candidate
      }
    }

    // If we're running in an Electron context, fall back to system node resolution
    if (process.versions?.electron) {
      console.log('[PathManager] Running in Electron context, trying system node as fallback');
      try {
        const systemNodePath = execSync(
          process.platform === 'win32' ? 'where node' : 'which node',
          {
            encoding: 'utf8',
          }
        )
          .split(/\r?\n/)
          .map(line => line.trim())
          .find(Boolean);

        if (systemNodePath) {
          console.log(`[PathManager] Found system node: ${systemNodePath}`);
          return systemNodePath;
        }
      } catch (error) {
        console.log(
          `[PathManager] Failed to find system node: ${error instanceof Error ? error.message : error}`
        );
        // Ignore failure and fall through to final fallback
      }

      console.log(`[PathManager] ⚠️ Falling back to executable name only: ${executableName}`);
      return executableName;
    }

    // Outside Electron (e.g., CLI invoked via Node), the current execPath should already be node
    console.log(`[PathManager] ⚠️ Using process.execPath as final fallback: ${process.execPath}`);
    return process.execPath;
  }

  /**
   * Get the path to the aglit CLI executable
   * Returns the bundled aglit CLI path if available, otherwise falls back to node + script
   */
  static getAglitCliPath(): string {
    const appPath = this.getAppInstallationPath();

    // Try different path patterns based on deployment scenario
    const candidatePaths = [
      path.join(appPath, 'packages/desktop-app/cli/dist/index.js'), // Development: monorepo structure
      path.join(appPath, 'node_modules/@aglit-ai/cli/dist/index.js'), // Production: installed package
      path.join(appPath, 'dist-electron/cli/index.js'), // Bundled: packaged app
    ];

    console.log('🔍 [Path Detection] Searching for aglit CLI in candidates:', candidatePaths);

    // Try each candidate path and return the first one that exists
    try {
      const fs = require('fs');
      for (const candidatePath of candidatePaths) {
        if (fs.existsSync(candidatePath)) {
          console.log('🔍 [Path Detection] Found aglit CLI at:', candidatePath);
          return candidatePath;
        }
      }
    } catch (error) {
      console.error('🔍 [Path Detection] Error checking aglit CLI existence:', error);
    }

    // Fallback - return the most likely path based on scenario
    const fallbackPath = candidatePaths[0];
    console.log('🔍 [Path Detection] No aglit CLI candidates found, using fallback:', fallbackPath);
    return fallbackPath;
  }

  /**
   * Get the path to the bundled Claude CLI executable
   * ALWAYS returns an absolute path that works regardless of cwd
   *
   * Priority order:
   * 1. ~/.aglit-ai/provider-modules/claude (avoids app translocation issues)
   * 2. App bundle paths (fallback for when provider modules aren't installed yet)
   */
  static getClaudeCliPath(): string {
    const candidatePaths: string[] = [];

    // HIGHEST PRIORITY: Check ~/.aglit-ai/provider-modules first
    // This solves translocation issues by using a stable path outside the app bundle
    const userDataPath = this.getUserDataPath();
    const providerModulePath = path.join(userDataPath, 'provider-modules', 'claude', 'cli.js');
    candidatePaths.push(providerModulePath);

    // FALLBACK: Check app bundle paths (for first run before provider modules are installed)
    const appPath = this.getAppInstallationPath();
    const workspaceRoot = this.findWorkspaceRoot();

    const basePaths = new Set<string>();
    basePaths.add(appPath);
    if (workspaceRoot) {
      basePaths.add(workspaceRoot);
    }
    basePaths.add(process.cwd());

    for (const basePath of basePaths) {
      candidatePaths.push(path.join(basePath, 'node_modules/@anthropic-ai/claude-code/cli.js'));
      candidatePaths.push(path.join(basePath, 'node_modules/.bin/claude'));
      candidatePaths.push(
        path.join(basePath, 'app.asar.unpacked/node_modules/@anthropic-ai/claude-code/cli.js')
      );
      candidatePaths.push(path.join(basePath, 'app.asar.unpacked/node_modules/.bin/claude'));
      candidatePaths.push(
        path.join(basePath, 'app.asar/node_modules/@anthropic-ai/claude-code/cli.js')
      );
      candidatePaths.push(path.join(basePath, 'app.asar/node_modules/.bin/claude'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/@anthropic-ai/claude-code/cli.js'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/.bin/claude'));
    }

    // Try each candidate path and return the first one that exists
    try {
      for (const candidatePath of candidatePaths) {
        if (fs.existsSync(candidatePath)) {
          // Resolve to absolute path to ensure it works from any cwd
          return path.resolve(candidatePath);
        }
      }
    } catch (error) {
      // Silent fallback
    }

    throw new Error(`Claude CLI executable not found. Checked:\n${candidatePaths.join('\n')}`);
  }

  /**
   * Get the path to the bundled Codex CLI executable
   * ALWAYS returns an absolute path that works regardless of cwd
   *
   * Priority order:
   * 1. ~/.aglit-ai/provider-modules/codex (avoids app translocation issues)
   * 2. App bundle paths (fallback for when provider modules aren't installed yet)
   */
  static getCodexCliPath(): string {
    const candidatePaths: string[] = [];

    // HIGHEST PRIORITY: Check ~/.aglit-ai/provider-modules first
    // This solves translocation issues by using a stable path outside the app bundle
    const userDataPath = this.getUserDataPath();
    const providerModulePath = path.join(
      userDataPath,
      'provider-modules',
      'codex',
      'bin',
      'codex.js'
    );
    candidatePaths.push(providerModulePath);

    // FALLBACK: Check app bundle paths (for first run before provider modules are installed)
    const appPath = this.getAppInstallationPath();
    const workspaceRoot = this.findWorkspaceRoot();

    const basePaths = new Set<string>();
    basePaths.add(appPath);
    if (workspaceRoot) {
      basePaths.add(workspaceRoot);
    }

    // Always include current working directory as a last-gasp fallback in dev shells
    basePaths.add(process.cwd());

    for (const basePath of basePaths) {
      candidatePaths.push(path.join(basePath, 'node_modules/@openai/codex/bin/codex.js'));
      candidatePaths.push(path.join(basePath, 'node_modules/.bin/codex'));
      candidatePaths.push(
        path.join(basePath, 'app.asar.unpacked/node_modules/@openai/codex/bin/codex.js')
      );
      candidatePaths.push(path.join(basePath, 'app.asar.unpacked/node_modules/.bin/codex'));
      candidatePaths.push(path.join(basePath, 'app.asar/node_modules/@openai/codex/bin/codex.js'));
      candidatePaths.push(path.join(basePath, 'app.asar/node_modules/.bin/codex'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/@openai/codex/bin/codex.js'));
      candidatePaths.push(path.join(basePath, 'app/node_modules/.bin/codex'));
    }

    // Try each candidate path and return the first one that exists
    try {
      for (const candidatePath of candidatePaths) {
        if (fs.existsSync(candidatePath)) {
          // Resolve to absolute path to ensure it works from any cwd
          return path.resolve(candidatePath);
        }
      }
    } catch (error) {
      // Silent fallback
    }

    // Fallback - return the most likely path as absolute
    return path.resolve(candidatePaths[0]);
  }

  /**
   * Create environment variables with the resolved app path
   * Used for MCP server configurations
   */
  static createEnvironmentWithPath(): Record<string, string> {
    const appPath = this.getAppInstallationPath();
    console.log('🔍 [Path Detection] Creating environment with app path:', appPath);

    return {
      AGLIT_AI_PATH: appPath,
    };
  }
}
