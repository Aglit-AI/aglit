// Path utilities for dynamic path detection and MCP server configuration
import { execPath } from 'process';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';

export class PathManager {
  /**
   * Find the workspace/monorepo root by walking up the directory tree
   * Looks for a directory containing both 'packages' and 'package.json'
   */
  static findWorkspaceRoot(): string | null {
    let currentDir = process.cwd();

    while (currentDir !== path.dirname(currentDir)) {
      try {
        const fs = require('fs');
        const hasPackages = fs.existsSync(path.join(currentDir, 'packages'));
        const hasPackageJson = fs.existsSync(path.join(currentDir, 'package.json'));

        if (hasPackages && hasPackageJson) {
          // Additional verification: check if this looks like our workspace
          const packageJsonPath = path.join(currentDir, 'package.json');
          const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

          // Check for workspace indicators
          if (packageJson.workspaces || packageJson.name?.includes('enterprise') ||
              (packageJson.scripts && Object.keys(packageJson.scripts).some(script =>
                script.includes('workspace') || script.includes('package')))) {
            console.log('🔍 [Path Detection] Found workspace root:', currentDir);
            return currentDir;
          }
        }
      } catch (error) {
        // Continue searching if we can't read package.json
      }

      currentDir = path.dirname(currentDir);
    }

    return null;
  }

  /**
   * Get the app installation path based on the current execution environment
   * Works across development, bundled app, and custom installation scenarios
   */
  static getAppInstallationPath(): string {
    if (process.env.AGLIT_AI_PATH) {
      console.log(`🔍 [Path Detection] Using AGLIT_AI_PATH: ${process.env.AGLIT_AI_PATH}`);
      return process.env.AGLIT_AI_PATH;
    }

    // Check if we're in development mode FIRST - HIGHEST PRIORITY
    if (process.env.NODE_ENV === 'development') {
      const workspaceRoot = this.findWorkspaceRoot();
      if (workspaceRoot) {
        console.log('🔍 [Path Detection] Found workspace root:', workspaceRoot);
        return workspaceRoot;
      }

      console.log('🔍 [Path Detection] Using current working directory for development');
      return process.cwd();
    }

    // Check if we're running in an Electron app bundle (production)
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = execPath.split('.app/Contents/')[0] + '.app';
      const resourcesPath = path.join(appBundlePath, 'Contents/Resources');

      console.log('🔍 [Path Detection] Detected app bundle execution:', {
        execPath,
        appBundlePath,
        resourcesPath
      });

      return resourcesPath;
    }

    // Fallback to current working directory
    console.log('🔍 [Path Detection] Using current working directory as fallback');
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
   * Handles multiple deployment scenarios:
   * 1. Development from monorepo root: /path/to/workspace-root
   * 2. Development from package dir: /path/to/workspace-root/packages/desktop-app
   * 3. Bundled Electron app: /Applications/AGLIT AI.app/Contents/Resources/app.asar.unpacked
   * 4. Custom installation: Via AGLIT_AI_PATH environment variable
   */
  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();

    // Scenario detection
    const isElectronBundle = appPath.includes('.app/Contents/Resources');
    const isInPackageDir = appPath.includes('/packages/') && !isElectronBundle;
    const isMonorepoRoot = this.findWorkspaceRoot() === appPath && !isInPackageDir && !isElectronBundle;

    console.log('🔍 [Path Detection] Scenario analysis:', {
      appPath,
      isElectronBundle,
      isInPackageDir,
      isMonorepoRoot
    });

    // Define path candidates based on scenario
    let candidatePaths: string[] = [];

    if (isElectronBundle) {
      // For bundled apps, MCP server is inside app.asar
      candidatePaths = [
        path.join(appPath, 'app.asar/node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
      ];
    } else {
      // Development paths
      candidatePaths = [
        // From monorepo root
        path.join(appPath, 'packages/api/dist/standalone/mcp-stdio-server.js'),
        // From desktop-app package directory (go up to monorepo root)
        path.join(appPath, '../api/dist/standalone/mcp-stdio-server.js'),
        // From desktop-app package directory (relative to parent)
        path.join(appPath, '../../packages/api/dist/standalone/mcp-stdio-server.js'),
        // Production paths
        path.join(appPath, 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
        path.join(appPath, 'dist-electron/desktop-app/electron/mcp-server/standalone.js'),
        path.join(appPath, 'packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js'),
      ];
    }

    // Try each candidate path and return the first one that exists
    try {
      const fs = require('fs');
      for (const candidatePath of candidatePaths) {
        if (fs.existsSync(candidatePath)) {
          console.log('🔍 [Path Detection] Found MCP standalone at:', candidatePath);
          return candidatePath;
        } else {
          console.log('🔍 [Path Detection] Candidate not found:', candidatePath);
        }
      }
    } catch (error) {
      console.error('🔍 [Path Detection] Error checking file existence:', error);
    }

    // Fallback - return the most likely path based on scenario
    const fallbackPath = candidatePaths[0];
    console.log('🔍 [Path Detection] No candidates found, using fallback:', fallbackPath);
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
        const relativePath = '../api/dist/standalone/mcp-stdio-server.js';
        console.log('🔍 [Path Detection] Using desktop-app relative MCP path for Claude Desktop:', relativePath);
        return relativePath;
      }

      // If running from monorepo root
      const relativePath = 'packages/api/dist/standalone/mcp-stdio-server.js';
      console.log('🔍 [Path Detection] Using monorepo root relative MCP path for Claude Desktop:', relativePath);
      return relativePath;
    }

    // For production environments
    const relativePath = 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js';
    console.log('🔍 [Path Detection] Using production relative MCP path for Claude Desktop:', relativePath);
    return relativePath;
  }

  /**
   * Get the path to the appropriate Node.js executable
   * When in Electron context, uses system node for spawning processes
   */
  static getNodeExecutablePath(): string {
    // Check if we're running inside Electron
    if (process.execPath.includes('Electron.app')) {
      // We're in Electron - use system node for spawning since Electron executable can't be used as node
      try {
        const { execSync } = require('child_process');
        const systemNodePath = execSync('which node', { encoding: 'utf8' }).trim();
        return systemNodePath;
      } catch (error) {
        return 'node';
      }
    }

    // Not in Electron - use current process path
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
      path.join(appPath, 'packages/cli/dist/index.js'),  // Development: monorepo structure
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
   * Returns the bundled Claude CLI path if available, otherwise falls back to system claude
   */
  static getClaudeCliPath(): string {
    // Always use a fixed workspace root path for Claude CLI lookup
    const fixedWorkspaceRoot = '/Users/allen/Projects/enterprise-desktop';

    // Try different path patterns based on deployment scenario
    const candidatePaths = [
      path.join(fixedWorkspaceRoot, 'node_modules/@anthropic-ai/claude-code/cli.js'),  // Development: monorepo structure
      path.join(fixedWorkspaceRoot, 'node_modules/.bin/claude'), // Binary symlink
    ];

    // Try each candidate path and return the first one that exists
    try {
      const fs = require('fs');
      for (const candidatePath of candidatePaths) {
        if (fs.existsSync(candidatePath)) {
          return candidatePath;
        }
      }
    } catch (error) {
      // Silent fallback
    }

    // Fallback - return the most likely path based on scenario
    return candidatePaths[0];
  }

  /**
   * Create environment variables with the resolved app path
   * Used for MCP server configurations
   */
  static createEnvironmentWithPath(): Record<string, string> {
    const appPath = this.getAppInstallationPath();
    console.log('🔍 [Path Detection] Creating environment with app path:', appPath);

    return {
      AGLIT_AI_PATH: appPath
    };
  }
}
