// Simplified path utilities for CLI (copied from @aglit-ai/types)
import { PathManager as SharedPathManager } from '@aglit-ai/types';
import * as path from 'path';

export class PathManager {
  static getAppInstallationPath(): string {
    return SharedPathManager.getAppInstallationPath();
  }

  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();
    const workspaceRoot = typeof (SharedPathManager as any).findWorkspaceRoot === 'function'
      ? (SharedPathManager as any).findWorkspaceRoot()
      : undefined;
    const baseCandidates = new Set<string>([
      appPath,
      process.cwd(),
      path.resolve(appPath, '..'),
    ]);
    if (workspaceRoot) {
      baseCandidates.add(workspaceRoot);
    }

    // Try different path patterns based on deployment scenario
    const candidatePaths: string[] = [];
    for (const base of baseCandidates) {
      candidatePaths.push(
        path.join(base, 'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js'),
        path.join(base, 'dist/standalone/mcp-stdio-server.js'),
        path.join(base, 'dist-electron/desktop-app/electron/mcp-server/standalone.js'),
        path.join(base, 'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js'),
        path.join(base, 'packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js')
      );
    }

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
    const workspaceRoot = typeof (SharedPathManager as any).findWorkspaceRoot === 'function'
      ? (SharedPathManager as any).findWorkspaceRoot()
      : undefined;
    const baseCandidates = new Set<string>([
      appPath,
      process.cwd(),
      path.resolve(appPath, '..')
    ]);
    if (workspaceRoot) {
      baseCandidates.add(workspaceRoot);
    }

    const candidatePaths: string[] = [];
    for (const base of baseCandidates) {
      candidatePaths.push(
        path.join(base, 'packages/desktop-app/api/dist/runtime/mcp-bridge-entry.js'),
        path.join(base, 'dist/runtime/mcp-bridge-entry.js'),
        path.join(base, 'node_modules/@aglit-ai/api/dist/runtime/mcp-bridge-entry.js'),
        path.join(base, 'packages/desktop-app/dist/runtime/mcp-bridge-entry.js')
      );
    }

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
    return SharedPathManager.getNodeExecutablePath();
  }

  static getAglitCliPath(): string {
    const appPath = this.getAppInstallationPath();
    const workspaceRoot = typeof (SharedPathManager as any).findWorkspaceRoot === 'function'
      ? (SharedPathManager as any).findWorkspaceRoot()
      : undefined;
    const baseCandidates = new Set<string>([
      appPath,
      process.cwd(),
      path.resolve(appPath, '..')
    ]);
    if (workspaceRoot) {
      baseCandidates.add(workspaceRoot);
    }

    // Try different path patterns based on deployment scenario
    const candidatePaths: string[] = [];
    for (const base of baseCandidates) {
      candidatePaths.push(
        path.join(base, 'node_modules/@aglit-ai/cli/dist/index.js'),
        path.join(base, 'packages/desktop-app/cli/dist/index.js'),
        path.join(base, 'dist-electron/cli/index.js')
      );
    }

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
