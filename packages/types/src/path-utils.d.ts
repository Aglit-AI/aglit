export declare class PathManager {
    /**
     * Get the app installation path based on the current execution environment
     * Works across development, bundled app, and custom installation scenarios
     */
    static getAppInstallationPath(): string;
    /**
     * Get the full path to the MCP standalone server
     * Handles multiple deployment scenarios:
     * 1. Development from monorepo root: /path/to/enterprise-desktop
     * 2. Development from package dir: /path/to/enterprise-desktop/packages/desktop-app
     * 3. Bundled Electron app: /Applications/AGLIT AI.app/Contents/Resources/app.asar.unpacked
     * 4. Custom installation: Via AGLIT_AI_PATH environment variable
     */
    static getMCPStandalonePath(): string;
    /**
     * Get the relative path to the MCP standalone server for Claude Desktop configuration
     * This works from the AGLIT_AI_PATH working directory in both development and production
     */
    static getMCPStandaloneRelativePath(): string;
    /**
     * Get the path to the bundled Node.js executable
     * Returns the bundled Node.js path if available, otherwise falls back to system node
     */
    static getNodeExecutablePath(): string;
    /**
     * Create environment variables with the resolved app path
     * Used for MCP server configurations
     */
    static createEnvironmentWithPath(): Record<string, string>;
}
//# sourceMappingURL=path-utils.d.ts.map