export declare class PathManager {
    /**
     * Find the workspace/monorepo root by walking up the directory tree
     * Looks for a directory containing both 'packages' and 'package.json'
     */
    static findWorkspaceRoot(): string | null;
    /**
     * Get the app installation path based on the current execution environment
     * Works across development, bundled app, and custom installation scenarios
     */
    static getAppInstallationPath(): string;
    /**
     * Get the user data directory that all agents should use for storage.
     * Always resolves to the ~/.aglit-ai folder regardless of execution context.
     * Ensures the directory exists to avoid race conditions for first-run setups.
     */
    static getUserDataPath(): string;
    /**
     * Get the full path to the MCP standalone server
     * ALWAYS returns an absolute path that works regardless of cwd
     */
    static getMCPStandalonePath(): string;
    /**
     * Get the relative path to the MCP standalone server for Claude Desktop configuration
     * This works from the AGLIT_AI_PATH working directory in both development and production
     */
    static getMCPStandaloneRelativePath(): string;
    /**
     * Get the path to the MCP bridge entry script used for container forwarding
     */
    static getMCPBridgeEntryPath(): string;
    /**
     * Get the path to the appropriate Node.js executable
     * When in Electron context, uses system node for spawning processes
     */
    static getNodeExecutablePath(): string;
    /**
     * Get the path to the aglit CLI executable
     * Returns the bundled aglit CLI path if available, otherwise falls back to node + script
     */
    static getAglitCliPath(): string;
    /**
     * Get the path to the bundled Claude CLI executable
     * ALWAYS returns an absolute path that works regardless of cwd
     */
    static getClaudeCliPath(): string;
    /**
     * Get the path to the bundled Codex CLI executable
     * ALWAYS returns an absolute path that works regardless of cwd
     */
    static getCodexCliPath(): string;
    /**
     * Create environment variables with the resolved app path
     * Used for MCP server configurations
     */
    static createEnvironmentWithPath(): Record<string, string>;
}
