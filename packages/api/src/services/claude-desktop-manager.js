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
exports.ClaudeDesktopManager = void 0;
const child_process_1 = require("child_process");
const util_1 = require("util");
const os_1 = require("os");
const path = __importStar(require("path"));
const fs = __importStar(require("fs/promises"));
const os = __importStar(require("os"));
const types_1 = require("@aglit-ai/types");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
class ClaudeDesktopManager {
    constructor(agentService) {
        this.agentService = agentService;
        this.CLAUDE_APP_PATH = '/Applications/Claude.app';
        this.CLAUDE_BUNDLE_ID = 'com.anthropic.Claude';
        this.mcpServers = new Map();
        this.basePort = 8081;
        this.projectRoot = process.cwd();
        // Note: initializeMCPServers is async and called on-demand in other methods
    }
    async initializeMCPServers() {
        console.log('🔧 [Claude Manager] Initializing MCP servers...');
        const agents = await this.agentService.getAllAgents();
        console.log('🔧 [Claude Manager] Found agents:', agents.map(a => ({ id: a.id, name: a.name })));
        agents.forEach((agent, index) => {
            const serverInfo = {
                agentId: agent.id,
                port: this.basePort, // All agents use the same backend port
                process: null,
                name: agent.name || agent.id
            };
            this.mcpServers.set(agent.id, serverInfo);
            console.log(`🔧 [Claude Manager] Registered server: ${agent.id} -> ${agent.name}`);
        });
        console.log('🔧 [Claude Manager] Total servers registered:', this.mcpServers.size);
    }
    /**
     * Attempts to restart Claude Desktop using multiple fallback methods
     */
    async restartClaudeDesktop() {
        // Only support macOS for now
        if ((0, os_1.platform)() !== 'darwin') {
            return {
                success: false,
                message: 'Claude Desktop auto-restart is only supported on macOS',
                error: 'Unsupported platform'
            };
        }
        console.log('🔄 [Claude Manager] Attempting to restart Claude Desktop...');
        // Try methods in order of preference
        const methods = [
            { name: 'applescript', method: this.tryAppleScriptRestart.bind(this) },
            { name: 'process', method: this.tryProcessRestart.bind(this) },
            { name: 'shell', method: this.tryShellRestart.bind(this) }
        ];
        for (const { name, method } of methods) {
            try {
                console.log(`🔄 [Claude Manager] Trying ${name} method...`);
                const success = await method();
                if (success) {
                    console.log(`✅ [Claude Manager] Successfully restarted Claude Desktop using ${name} method`);
                    return {
                        success: true,
                        method: name,
                        message: `Claude Desktop restarted successfully using ${name} method`
                    };
                }
            }
            catch (error) {
                console.warn(`⚠️ [Claude Manager] ${name} method failed:`, error);
                continue;
            }
        }
        console.error('❌ [Claude Manager] All restart methods failed');
        return {
            success: false,
            message: 'Failed to restart Claude Desktop automatically. Please restart manually.',
            error: 'All restart methods failed'
        };
    }
    /**
     * Method 1: Use AppleScript to gracefully quit and restart Claude Desktop
     * This is the most user-friendly approach
     */
    async tryAppleScriptRestart() {
        try {
            // First, check if Claude is running
            const { stdout: runningCheck } = await execAsync(`osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`);
            const isRunning = runningCheck.trim() === 'true';
            if (isRunning) {
                // Gracefully quit Claude Desktop
                console.log('🔄 [Claude Manager] Gracefully quitting Claude Desktop...');
                await execAsync(`osascript -e 'tell application "Claude" to quit'`);
                // Wait a moment for the app to fully quit
                await this.sleep(1000);
            }
            // Start Claude Desktop
            console.log('🔄 [Claude Manager] Starting Claude Desktop...');
            await execAsync(`open -a "Claude"`);
            // Wait a moment and verify it started
            await this.sleep(2000);
            const { stdout: startCheck } = await execAsync(`osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`);
            const didStart = startCheck.trim() === 'true';
            return didStart;
        }
        catch (error) {
            console.error('AppleScript restart failed:', error);
            return false;
        }
    }
    /**
     * Method 2: Find Claude processes and restart using process management
     * More aggressive than AppleScript but still relatively clean
     */
    async tryProcessRestart() {
        try {
            // Find Claude Desktop processes
            const { stdout } = await execAsync(`ps aux | grep -i "Claude.app/Contents/MacOS/Claude" | grep -v grep`);
            if (stdout.trim()) {
                // Extract PIDs
                const lines = stdout.trim().split('\n');
                const pids = lines.map(line => {
                    const parts = line.trim().split(/\s+/);
                    return parts[1]; // PID is second column
                }).filter(pid => pid && !isNaN(parseInt(pid)));
                if (pids.length > 0) {
                    console.log(`🔄 [Claude Manager] Found Claude processes: ${pids.join(', ')}`);
                    // Gracefully terminate main processes first (SIGTERM)
                    for (const pid of pids) {
                        try {
                            await execAsync(`kill -TERM ${pid}`);
                        }
                        catch (error) {
                            console.warn(`Failed to send TERM signal to PID ${pid}:`, error);
                        }
                    }
                    // Wait for graceful shutdown
                    await this.sleep(2000);
                    // Force kill any remaining processes (SIGKILL)
                    for (const pid of pids) {
                        try {
                            await execAsync(`kill -9 ${pid} 2>/dev/null || true`);
                        }
                        catch (error) {
                            // Ignore errors - process might already be dead
                        }
                    }
                }
            }
            // Wait a moment before restarting
            await this.sleep(1000);
            // Start Claude Desktop
            await execAsync(`open -a "Claude"`);
            // Wait and verify it started
            await this.sleep(2000);
            const { stdout: checkResult } = await execAsync(`ps aux | grep -i "Claude.app/Contents/MacOS/Claude" | grep -v grep`);
            return checkResult.trim().length > 0;
        }
        catch (error) {
            console.error('Process restart failed:', error);
            return false;
        }
    }
    /**
     * Method 3: Nuclear option - killall and restart
     * Most aggressive but most likely to work
     */
    async tryShellRestart() {
        try {
            // Kill all Claude processes
            console.log('🔄 [Claude Manager] Force killing all Claude processes...');
            await execAsync(`killall Claude 2>/dev/null || true`);
            // Wait for processes to die
            await this.sleep(2000);
            // Start Claude Desktop
            console.log('🔄 [Claude Manager] Starting Claude Desktop...');
            await execAsync(`open -a "Claude"`);
            // Wait and verify it started
            await this.sleep(3000);
            const { stdout } = await execAsync(`ps aux | grep -i "Claude.app/Contents/MacOS/Claude" | grep -v grep`);
            return stdout.trim().length > 0;
        }
        catch (error) {
            console.error('Shell restart failed:', error);
            return false;
        }
    }
    /**
     * Check if Claude Desktop is currently running
     */
    async isClaudeDesktopRunning() {
        try {
            if ((0, os_1.platform)() !== 'darwin') {
                return false;
            }
            const { stdout } = await execAsync(`osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`);
            return stdout.trim() === 'true';
        }
        catch (error) {
            console.error('Failed to check Claude Desktop status:', error);
            return false;
        }
    }
    /**
     * Helper method to sleep for specified milliseconds
     */
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    async generateClaudeDesktopConfig() {
        // Ensure MCP servers are initialized
        if (this.mcpServers.size === 0) {
            await this.initializeMCPServers();
        }
        const config = {
            mcpServers: {}
        };
        console.log('🔧 [Claude Manager] Generating config:', {
            mcpServersCount: this.mcpServers.size,
            serverEntries: Array.from(this.mcpServers.entries()).map(([id, info]) => ({ id, name: info.name }))
        });
        for (const [agentId, serverInfo] of this.mcpServers) {
            const serverConfig = {
                command: types_1.PathManager.getNodeExecutablePath(),
                args: [
                    types_1.PathManager.getMCPStandalonePath(), // Use absolute path instead of relative
                    "--agent-id",
                    agentId
                ],
                env: types_1.PathManager.createEnvironmentWithPath()
            };
            config.mcpServers[serverInfo.name] = serverConfig;
            console.log(`🔧 [Claude Manager] Added server: ${serverInfo.name} -> ${agentId}`);
        }
        console.log('🔧 [Claude Manager] Final config:', JSON.stringify(config, null, 2));
        return config;
    }
    async writeClaudeDesktopConfig() {
        const config = await this.generateClaudeDesktopConfig();
        const configPath = path.join(os.homedir(), 'Library/Application Support/Claude/claude_desktop_config.json');
        try {
            // Ensure directory exists
            await fs.mkdir(path.dirname(configPath), { recursive: true });
            // Write config
            await fs.writeFile(configPath, JSON.stringify(config, null, 2));
            console.log('✅ Claude Desktop configuration written to:', configPath);
            return configPath;
        }
        catch (error) {
            console.error('Failed to write Claude Desktop config:', error);
            throw error;
        }
    }
    async getMCPServerStatus() {
        // Ensure MCP servers are initialized
        if (this.mcpServers.size === 0) {
            await this.initializeMCPServers();
        }
        return Array.from(this.mcpServers.entries()).map(([agentId, info]) => ({
            agentId,
            name: info.name,
            port: info.port,
            running: !!info.process
        }));
    }
}
exports.ClaudeDesktopManager = ClaudeDesktopManager;
// Export singleton instance - disabled for now due to circular dependency with AgentManagementService
// TODO: Implement proper dependency injection for ClaudeDesktopManager
// export const claudeDesktopManager = new ClaudeDesktopManager();
