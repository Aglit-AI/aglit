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

    // Check if we're in development mode first (prioritize development workspace)
    if (process.env.NODE_ENV === 'development' || process.cwd().includes('enterprise-desktop')) {
      console.log('🔍 [Path Detection] Using current working directory for development');
      return process.cwd();
    }

    // Check if we're running in an Electron app bundle (production)
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = execPath.split('.app/Contents/')[0] + '.app';
      const resourcesPath = path.join(appBundlePath, 'Contents/Resources/app.asar.unpacked');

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
   * Get the full path to the MCP standalone server
   */
  static getMCPStandalonePath(): string {
    const appPath = this.getAppInstallationPath();

    // Check if we're in a development workspace environment
    const workspacePath = path.join(appPath, "packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js");
    const bundledPath = path.join(appPath, "dist-electron/desktop-app/electron/mcp-server/standalone.js");

    // Try workspace path first (development), then bundled path (production)
    try {
      const fs = require('fs');
      if (fs.existsSync(workspacePath)) {
        console.log('🔍 [Path Detection] Using workspace MCP path:', workspacePath);
        return workspacePath;
      }
    } catch (error) {
      // Fall through to bundled path
    }

    console.log('🔍 [Path Detection] Using bundled MCP path:', bundledPath);
    return bundledPath;
  }

  /**
   * Get the relative path to the MCP standalone server for Claude Desktop configuration
   * This works from the AGLIT_AI_PATH working directory in both development and production
   */
  static getMCPStandaloneRelativePath(): string {
    // The relative path is the same for both development and production
    // since both environments have dist-electron in their AGLIT_AI_PATH
    const relativePath = "dist-electron/desktop-app/electron/mcp-server/standalone.js";
    console.log('🔍 [Path Detection] Using relative MCP path for Claude Desktop:', relativePath);
    return relativePath;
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