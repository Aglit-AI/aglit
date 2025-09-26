// Simplified path utilities for CLI (copied from @aglit-ai/types)
import { execPath } from 'process';
import * as path from 'path';

export class PathManager {
  static getAppInstallationPath(): string {
    // 1. Environment variable (highest priority)
    if (process.env.AGLIT_AI_PATH) {
      return process.env.AGLIT_AI_PATH;
    }

    // 2. App bundle detection for macOS
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = execPath.split('.app/Contents/')[0] + '.app';
      return path.join(appBundlePath, 'Contents/Resources/app.asar.unpacked');
    }

    // 3. Development fallback
    return process.cwd();
  }

  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();

    // Try different path patterns based on deployment scenario
    const candidatePaths: string[] = [
      path.join(appPath, 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
      path.join(appPath, 'packages/api/dist/standalone/mcp-stdio-server.js'),
      path.join(appPath, 'dist-electron/desktop-app/electron/mcp-server/standalone.js'),
      path.join(appPath, 'packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js'),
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
      // Ignore file system errors
    }

    // Fallback - return the most likely path based on scenario
    return candidatePaths[0];
  }

  static getMCPStandaloneRelativePath(): string {
    return 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js';
  }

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
          return bundledNodePath;
        } catch (accessError: any) {
          // Not executable, fall through
        }
      }
    } catch (error: any) {
      // File system error, fall through
    }

    // Fallback to current Node.js executable (absolute path)
    return process.execPath;
  }

  static getAglitCliPath(): string {
    const appPath = this.getAppInstallationPath();

    // Try different path patterns based on deployment scenario
    const candidatePaths: string[] = [
      path.join(appPath, 'node_modules/@aglit-ai/cli/dist/index.js'),
      path.join(appPath, 'packages/cli/dist/index.js'),
      path.join(appPath, 'dist-electron/cli/index.js'),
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
      // Ignore file system errors
    }

    // Fallback - return the most likely path based on scenario
    return candidatePaths[0];
  }

  static createEnvironmentWithPath(): Record<string, string> {
    const appPath = this.getAppInstallationPath();
    return {
      AGLIT_AI_PATH: appPath,
      NODE_ENV: process.env.NODE_ENV || 'production',
    };
  }
}
