// Path utilities for dynamic path detection and MCP server configuration
import { execPath } from 'process';
import * as path from 'path';

export class PathManager {
  /**
   * Get the app installation path based on the current execution environment
   * Works across development, bundled app, and custom installation scenarios
   */
  static getAppInstallationPath(): string {
    if (process.env.AGLIT_AI_PATH) {
      console.log(`🔍 [Path Detection] Using AGLIT_AI_PATH: ${process.env.AGLIT_AI_PATH}`);
      return process.env.AGLIT_AI_PATH;
    }

    // Check if we're running in an Electron app bundle (production) - FIRST PRIORITY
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

    // Check if we're in development mode (after bundle detection)
    if (process.env.NODE_ENV === 'development' || process.cwd().includes('enterprise-desktop')) {
      console.log('🔍 [Path Detection] Using current working directory for development');
      return process.cwd();
    }

    // Fallback to current working directory
    console.log('🔍 [Path Detection] Using current working directory as fallback');
    return process.cwd();
  }

  /**
   * Get the full path to the MCP standalone server
   * Handles multiple deployment scenarios:
   * 1. Development from monorepo root: /path/to/enterprise-desktop
   * 2. Development from package dir: /path/to/enterprise-desktop/packages/desktop-app
   * 3. Bundled Electron app: /Applications/AGLIT AI.app/Contents/Resources/app.asar.unpacked
   * 4. Custom installation: Via AGLIT_AI_PATH environment variable
   */
  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();

    // Scenario detection
    const isElectronBundle = appPath.includes('.app/Contents/Resources');
    const isInPackageDir = appPath.includes('/packages/') && !isElectronBundle;
    const isMonorepoRoot = appPath.includes('enterprise-desktop') && !isInPackageDir && !isElectronBundle;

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
    if (process.env.NODE_ENV === 'development' || cwd.includes('enterprise-desktop')) {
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
   * Get the path to the bundled Node.js executable
   * Returns the bundled Node.js path if available, otherwise falls back to system node
   */
  static getNodeExecutablePath(): string {
    const appPath = this.getAppInstallationPath();

    // Determine expected Node.js executable name based on platform
    const isWindows = process.platform === 'win32';
    const nodeExecutable = isWindows ? 'node.exe' : 'node';

    // Check for bundled Node.js in runtime directory
    const bundledNodePath = path.join(appPath, 'dist-electron/runtime', nodeExecutable);

    try {
      const fs = require('fs');
      if (fs.existsSync(bundledNodePath)) {
        // Verify it's executable (on Unix-like systems)
        try {
          if (!isWindows) {
            fs.accessSync(bundledNodePath, fs.constants.X_OK);
          }
          console.log('🔍 [Path Detection] Using bundled Node.js:', bundledNodePath);
          return bundledNodePath;
        } catch (accessError: any) {
          console.warn('🔍 [Path Detection] Bundled Node.js not executable:', accessError.message);
        }
      } else {
        console.log('🔍 [Path Detection] Bundled Node.js not found at:', bundledNodePath);
      }
    } catch (error: any) {
      console.warn('🔍 [Path Detection] Error checking bundled Node.js:', error.message);
    }

    // Fallback to current Node.js executable (absolute path)
    console.log('🔍 [Path Detection] Using system Node.js:', process.execPath);
    return process.execPath;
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
