"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.PathManager = void 0;
// Path utilities for dynamic path detection and MCP server configuration
const process_1 = require("process");
const path = __importStar(require("path"));
class PathManager {
    /**
     * Get the app installation path based on the current execution environment
     * Works across development, bundled app, and custom installation scenarios
     */
    static getAppInstallationPath() {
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
        if (process_1.execPath.includes('.app/Contents/')) {
            const appBundlePath = process_1.execPath.split('.app/Contents/')[0] + '.app';
            const resourcesPath = path.join(appBundlePath, 'Contents/Resources/app.asar.unpacked');
            console.log('🔍 [Path Detection] Detected app bundle execution:', {
                execPath: process_1.execPath,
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
     * Handles multiple deployment scenarios:
     * 1. Development from monorepo root: /path/to/enterprise-desktop
     * 2. Development from package dir: /path/to/enterprise-desktop/packages/desktop-app
     * 3. Bundled Electron app: /Applications/AGLIT AI.app/Contents/Resources/app.asar.unpacked
     * 4. Custom installation: Via AGLIT_AI_PATH environment variable
     */
    static getMCPStandalonePath() {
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
        let candidatePaths = [];
        if (isElectronBundle) {
            // Bundled Electron app - standalone.js is in the asar.unpacked structure
            candidatePaths = [
                path.join(appPath, "dist-electron/desktop-app/electron/mcp-server/standalone.js"),
                path.join(appPath, "packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js")
            ];
        }
        else if (isInPackageDir) {
            // Development from packages/desktop-app directory
            candidatePaths = [
                path.join(appPath, "dist-electron/desktop-app/electron/mcp-server/standalone.js")
            ];
        }
        else if (isMonorepoRoot) {
            // Development from monorepo root
            candidatePaths = [
                path.join(appPath, "packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js")
            ];
        }
        else {
            // Custom installation or fallback - try both patterns
            candidatePaths = [
                path.join(appPath, "dist-electron/desktop-app/electron/mcp-server/standalone.js"),
                path.join(appPath, "packages/desktop-app/dist-electron/desktop-app/electron/mcp-server/standalone.js")
            ];
        }
        // Try each candidate path and return the first one that exists
        try {
            const fs = require('fs');
            for (const candidatePath of candidatePaths) {
                if (fs.existsSync(candidatePath)) {
                    console.log('🔍 [Path Detection] Found MCP standalone at:', candidatePath);
                    return candidatePath;
                }
                else {
                    console.log('🔍 [Path Detection] Candidate not found:', candidatePath);
                }
            }
        }
        catch (error) {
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
    static getMCPStandaloneRelativePath() {
        // The relative path is the same for both development and production
        // since both environments have dist-electron in their AGLIT_AI_PATH
        const relativePath = "dist-electron/desktop-app/electron/mcp-server/standalone.js";
        console.log('🔍 [Path Detection] Using relative MCP path for Claude Desktop:', relativePath);
        return relativePath;
    }
    /**
     * Get the path to the bundled Node.js executable
     * Returns the bundled Node.js path if available, otherwise falls back to system node
     */
    static getNodeExecutablePath() {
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
                }
                catch (accessError) {
                    console.warn('🔍 [Path Detection] Bundled Node.js not executable:', accessError.message);
                }
            }
            else {
                console.log('🔍 [Path Detection] Bundled Node.js not found at:', bundledNodePath);
            }
        }
        catch (error) {
            console.warn('🔍 [Path Detection] Error checking bundled Node.js:', error.message);
        }
        // Fallback to system node
        console.log('🔍 [Path Detection] Using system Node.js: node');
        return 'node';
    }
    /**
     * Create environment variables with the resolved app path
     * Used for MCP server configurations
     */
    static createEnvironmentWithPath() {
        const appPath = this.getAppInstallationPath();
        console.log('🔍 [Path Detection] Creating environment with app path:', appPath);
        return {
            AGLIT_AI_PATH: appPath
        };
    }
}
exports.PathManager = PathManager;
//# sourceMappingURL=path-utils.js.map