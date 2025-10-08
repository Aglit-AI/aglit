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
      path.join(appPath, 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js'),
      path.join(appPath, 'dist/standalone/mcp-stdio-server.js'),
      path.join(appPath, 'dist-electron/desktop-app/electron/mcp-server/standalone.js'),
      path.join(appPath, 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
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
    return 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';
  }

  static getMCPBridgeEntryPath(): string {
    const appPath = this.getAppInstallationPath();

    const candidatePaths: string[] = [
      path.join(appPath, 'packages/desktop-app/api/dist/runtime/mcp-bridge-entry.js'),
      path.join(appPath, 'dist/runtime/mcp-bridge-entry.js'),
      path.join(appPath, 'node_modules/@aglit-ai/api/dist/runtime/mcp-bridge-entry.js'),
      path.join(appPath, 'packages/desktop-app/dist/runtime/mcp-bridge-entry.js'),
    ];

    try {
      const fs = require('fs');
      for (const candidatePath of candidatePaths) {
        if (fs.existsSync(candidatePath)) {
          return candidatePath;
        }
      }
    } catch {
      // ignore
    }

    return candidatePaths[0];
  }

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

  static getAglitCliPath(): string {
    const appPath = this.getAppInstallationPath();

    // Try different path patterns based on deployment scenario
    const candidatePaths: string[] = [
      path.join(appPath, 'node_modules/@aglit-ai/cli/dist/index.js'),
      path.join(appPath, 'packages/desktop-app/cli/dist/index.js'),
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
