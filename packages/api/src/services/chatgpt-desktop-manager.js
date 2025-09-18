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
exports.ChatGPTDesktopManager = void 0;
const child_process_1 = require("child_process");
const util_1 = require("util");
const os_1 = require("os");
const path = __importStar(require("path"));
const fs = __importStar(require("fs/promises"));
const os = __importStar(require("os"));
const types_1 = require("@aglit-ai/types");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
class ChatGPTDesktopManager {
    constructor(agentService) {
        this.agentService = agentService;
        this.mcpServers = new Map();
        this.basePort = 8081;
        this.projectRoot = process.cwd();
    }
    async ensureMCPServersInitialized() {
        if (this.mcpServers.size === 0) {
            const agents = await this.agentService.getAllAgents();
            agents.forEach((agent, index) => {
                const serverInfo = {
                    agentId: agent.id,
                    port: this.basePort, // All agents use the same backend port
                    process: null,
                    name: agent.name || agent.id
                };
                this.mcpServers.set(agent.id, serverInfo);
            });
        }
    }
    /**
     * Get the correct configuration file path for ChatGPT Desktop based on platform
     */
    getChatGPTConfigPath() {
        const currentPlatform = (0, os_1.platform)();
        switch (currentPlatform) {
            case 'darwin': // macOS
                return path.join(os.homedir(), 'Library/Application Support/ChatGPT/mcp.json');
            case 'win32': // Windows
                const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming');
                return path.join(appData, 'ChatGPT/mcp.json');
            case 'linux': // Linux (if supported in future)
                return path.join(os.homedir(), '.config/ChatGPT/mcp.json');
            default:
                throw new Error(`Unsupported platform: ${currentPlatform}`);
        }
    }
    /**
     * Attempts to restart ChatGPT Desktop using process management
     */
    async restartChatGPTDesktop() {
        const currentPlatform = (0, os_1.platform)();
        console.log('🔄 [ChatGPT Manager] Attempting to restart ChatGPT Desktop...');
        // Try methods based on platform
        const methods = currentPlatform === 'darwin'
            ? [
                { name: 'process', method: this.tryProcessRestartMacOS.bind(this) },
                { name: 'shell', method: this.tryShellRestartMacOS.bind(this) }
            ]
            : currentPlatform === 'win32'
                ? [
                    { name: 'process', method: this.tryProcessRestartWindows.bind(this) },
                    { name: 'shell', method: this.tryShellRestartWindows.bind(this) }
                ]
                : [];
        if (methods.length === 0) {
            return {
                success: false,
                message: 'ChatGPT Desktop auto-restart is only supported on macOS and Windows',
                error: 'Unsupported platform'
            };
        }
        for (const { name, method } of methods) {
            try {
                console.log(`🔄 [ChatGPT Manager] Trying ${name} method...`);
                const success = await method();
                if (success) {
                    console.log(`✅ [ChatGPT Manager] Successfully restarted ChatGPT Desktop using ${name} method`);
                    return {
                        success: true,
                        method: name,
                        message: `ChatGPT Desktop restarted successfully using ${name} method`
                    };
                }
            }
            catch (error) {
                console.warn(`⚠️ [ChatGPT Manager] ${name} method failed:`, error);
                continue;
            }
        }
        console.error('❌ [ChatGPT Manager] All restart methods failed');
        return {
            success: false,
            message: 'Failed to restart ChatGPT Desktop automatically. Please restart manually.',
            error: 'All restart methods failed'
        };
    }
    /**
     * macOS process restart method
     */
    async tryProcessRestartMacOS() {
        try {
            // Find ChatGPT Desktop processes
            const { stdout } = await execAsync(`ps aux | grep -i "ChatGPT" | grep -v grep`);
            if (stdout.trim()) {
                // Extract PIDs
                const lines = stdout.trim().split('\n');
                const pids = lines.map(line => {
                    const parts = line.trim().split(/\s+/);
                    return parts[1]; // PID is second column
                }).filter(pid => pid && !isNaN(parseInt(pid)));
                if (pids.length > 0) {
                    console.log(`🔄 [ChatGPT Manager] Found ChatGPT processes: ${pids.join(', ')}`);
                    // Gracefully terminate processes first (SIGTERM)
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
            // Start ChatGPT Desktop
            await execAsync(`open -a "ChatGPT"`);
            // Wait and verify it started
            await this.sleep(3000);
            const { stdout: checkResult } = await execAsync(`ps aux | grep -i "ChatGPT" | grep -v grep`);
            return checkResult.trim().length > 0;
        }
        catch (error) {
            console.error('macOS process restart failed:', error);
            return false;
        }
    }
    /**
     * macOS shell restart method (nuclear option)
     */
    async tryShellRestartMacOS() {
        try {
            // Kill all ChatGPT processes
            console.log('🔄 [ChatGPT Manager] Force killing all ChatGPT processes...');
            await execAsync(`killall ChatGPT 2>/dev/null || true`);
            // Wait for processes to die
            await this.sleep(2000);
            // Start ChatGPT Desktop
            console.log('🔄 [ChatGPT Manager] Starting ChatGPT Desktop...');
            await execAsync(`open -a "ChatGPT"`);
            // Wait and verify it started
            await this.sleep(3000);
            const { stdout } = await execAsync(`ps aux | grep -i "ChatGPT" | grep -v grep`);
            return stdout.trim().length > 0;
        }
        catch (error) {
            console.error('macOS shell restart failed:', error);
            return false;
        }
    }
    /**
     * Windows process restart method
     */
    async tryProcessRestartWindows() {
        try {
            // Find ChatGPT Desktop processes
            const { stdout } = await execAsync(`tasklist /FI "IMAGENAME eq ChatGPT.exe" /FO CSV`);
            if (stdout.includes('ChatGPT.exe')) {
                console.log('🔄 [ChatGPT Manager] Found ChatGPT process, terminating...');
                // Gracefully terminate
                await execAsync(`taskkill /IM ChatGPT.exe /T`);
                await this.sleep(2000);
                // Force terminate if still running
                await execAsync(`taskkill /IM ChatGPT.exe /F /T 2>nul || true`);
            }
            // Wait a moment before restarting
            await this.sleep(1000);
            // Start ChatGPT Desktop (assuming it's in PATH or common install location)
            await execAsync(`start ChatGPT`);
            // Wait and verify it started
            await this.sleep(3000);
            const { stdout: checkResult } = await execAsync(`tasklist /FI "IMAGENAME eq ChatGPT.exe" /FO CSV`);
            return checkResult.includes('ChatGPT.exe');
        }
        catch (error) {
            console.error('Windows process restart failed:', error);
            return false;
        }
    }
    /**
     * Windows shell restart method
     */
    async tryShellRestartWindows() {
        try {
            // Force kill all ChatGPT processes
            console.log('🔄 [ChatGPT Manager] Force killing all ChatGPT processes...');
            await execAsync(`taskkill /IM ChatGPT.exe /F /T 2>nul || true`);
            // Wait for processes to die
            await this.sleep(2000);
            // Start ChatGPT Desktop
            console.log('🔄 [ChatGPT Manager] Starting ChatGPT Desktop...');
            await execAsync(`start ChatGPT`);
            // Wait and verify it started
            await this.sleep(3000);
            const { stdout } = await execAsync(`tasklist /FI "IMAGENAME eq ChatGPT.exe" /FO CSV`);
            return stdout.includes('ChatGPT.exe');
        }
        catch (error) {
            console.error('Windows shell restart failed:', error);
            return false;
        }
    }
    /**
     * Check if ChatGPT Desktop is currently running
     */
    async isChatGPTDesktopRunning() {
        try {
            const currentPlatform = (0, os_1.platform)();
            if (currentPlatform === 'darwin') {
                const { stdout } = await execAsync(`ps aux | grep -i "ChatGPT" | grep -v grep`);
                return stdout.trim().length > 0;
            }
            else if (currentPlatform === 'win32') {
                const { stdout } = await execAsync(`tasklist /FI "IMAGENAME eq ChatGPT.exe" /FO CSV`);
                return stdout.includes('ChatGPT.exe');
            }
            return false;
        }
        catch (error) {
            console.error('Failed to check ChatGPT Desktop status:', error);
            return false;
        }
    }
    /**
     * Helper method to sleep for specified milliseconds
     */
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    /**
     * Generate ChatGPT Desktop MCP configuration
     */
    async generateChatGPTDesktopConfig() {
        await this.ensureMCPServersInitialized();
        const config = {
            mcpServers: {}
        };
        console.log('🔧 [ChatGPT Manager] Generating config:', {
            mcpServersCount: this.mcpServers.size,
            serverEntries: Array.from(this.mcpServers.entries()).map(([id, info]) => ({ id, name: info.name }))
        });
        for (const [agentId, serverInfo] of this.mcpServers) {
            // Use a clean server name for ChatGPT (replace spaces and special chars)
            const cleanName = serverInfo.name.replace(/[^a-zA-Z0-9-_]/g, '-').toLowerCase();
            const serverConfig = {
                command: types_1.PathManager.getNodeExecutablePath(),
                args: [
                    types_1.PathManager.getMCPStandalonePath(),
                    "--agent-id",
                    agentId
                ],
                env: types_1.PathManager.createEnvironmentWithPath()
            };
            config.mcpServers[cleanName] = serverConfig;
            console.log(`🔧 [ChatGPT Manager] Added server: ${cleanName} -> ${agentId}`);
        }
        console.log('🔧 [ChatGPT Manager] Final config:', JSON.stringify(config, null, 2));
        return config;
    }
    /**
     * Write ChatGPT Desktop MCP configuration file
     */
    async writeChatGPTDesktopConfig() {
        const config = await this.generateChatGPTDesktopConfig();
        const configPath = this.getChatGPTConfigPath();
        try {
            // Ensure directory exists
            await fs.mkdir(path.dirname(configPath), { recursive: true });
            // Write config
            await fs.writeFile(configPath, JSON.stringify(config, null, 2));
            console.log('✅ ChatGPT Desktop configuration written to:', configPath);
            return configPath;
        }
        catch (error) {
            console.error('Failed to write ChatGPT Desktop config:', error);
            throw error;
        }
    }
    /**
     * Get MCP server status information
     */
    async getMCPServerStatus() {
        await this.ensureMCPServersInitialized();
        return Array.from(this.mcpServers.entries()).map(([agentId, info]) => ({
            agentId,
            name: info.name,
            port: info.port,
            running: !!info.process
        }));
    }
}
exports.ChatGPTDesktopManager = ChatGPTDesktopManager;
