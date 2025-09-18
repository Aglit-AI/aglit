import { exec, spawn, ChildProcess } from 'child_process';
import { promisify } from 'util';
import { platform } from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';
import { AgentManagementService } from './agent-management-service';
import { PathManager } from '@aglit-ai/types';

const execAsync = promisify(exec);

export interface RestartResult {
  success: boolean;
  method?: 'applescript' | 'process' | 'shell';
  message: string;
  error?: string;
}

interface MCPServerProcess {
  agentId: string;
  port: number;
  process: ChildProcess | null;
  name: string;
}

export class ClaudeDesktopManager {
  private readonly CLAUDE_APP_PATH = '/Applications/Claude.app';
  private readonly CLAUDE_BUNDLE_ID = 'com.anthropic.Claude';
  private mcpServers: Map<string, MCPServerProcess> = new Map();
  private basePort = 8081;
  private projectRoot: string;

  constructor(private agentService: AgentManagementService) {
    this.projectRoot = process.cwd();
    // Note: initializeMCPServers is async and called on-demand in other methods
  }

  private async initializeMCPServers() {
    console.log('🔧 [Claude Manager] Initializing MCP servers...');
    const agents = await this.agentService.getAllAgents();

    console.log('🔧 [Claude Manager] Found agents:', agents.map(a => ({ id: a.id, name: a.name })));

    agents.forEach((agent, index) => {
      const serverInfo: MCPServerProcess = {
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
  async restartClaudeDesktop(): Promise<RestartResult> {
    // Only support macOS for now
    if (platform() !== 'darwin') {
      return {
        success: false,
        message: 'Claude Desktop auto-restart is only supported on macOS',
        error: 'Unsupported platform'
      };
    }

    console.log('🔄 [Claude Manager] Attempting to restart Claude Desktop...');

    // Try methods in order of preference
    const methods = [
      { name: 'applescript' as const, method: this.tryAppleScriptRestart.bind(this) },
      { name: 'process' as const, method: this.tryProcessRestart.bind(this) },
      { name: 'shell' as const, method: this.tryShellRestart.bind(this) }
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
      } catch (error) {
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
  private async tryAppleScriptRestart(): Promise<boolean> {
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
    } catch (error) {
      console.error('AppleScript restart failed:', error);
      return false;
    }
  }

  /**
   * Method 2: Find Claude processes and restart using process management
   * More aggressive than AppleScript but still relatively clean
   */
  private async tryProcessRestart(): Promise<boolean> {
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
            } catch (error) {
              console.warn(`Failed to send TERM signal to PID ${pid}:`, error);
            }
          }

          // Wait for graceful shutdown
          await this.sleep(2000);

          // Force kill any remaining processes (SIGKILL)
          for (const pid of pids) {
            try {
              await execAsync(`kill -9 ${pid} 2>/dev/null || true`);
            } catch (error) {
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

    } catch (error) {
      console.error('Process restart failed:', error);
      return false;
    }
  }

  /**
   * Method 3: Nuclear option - killall and restart
   * Most aggressive but most likely to work
   */
  private async tryShellRestart(): Promise<boolean> {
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

    } catch (error) {
      console.error('Shell restart failed:', error);
      return false;
    }
  }

  /**
   * Check if Claude Desktop is currently running
   */
  async isClaudeDesktopRunning(): Promise<boolean> {
    try {
      if (platform() !== 'darwin') {
        return false;
      }

      const { stdout } = await execAsync(`osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`);
      return stdout.trim() === 'true';
    } catch (error) {
      console.error('Failed to check Claude Desktop status:', error);
      return false;
    }
  }

  /**
   * Helper method to sleep for specified milliseconds
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async generateClaudeDesktopConfig(): Promise<any> {
    // Ensure MCP servers are initialized
    if (this.mcpServers.size === 0) {
      await this.initializeMCPServers();
    }

    const config = {
      mcpServers: {} as any
    };

    console.log('🔧 [Claude Manager] Generating config:', {
      mcpServersCount: this.mcpServers.size,
      serverEntries: Array.from(this.mcpServers.entries()).map(([id, info]) => ({ id, name: info.name }))
    });

    for (const [agentId, serverInfo] of this.mcpServers) {
      const serverConfig = {
        command: PathManager.getNodeExecutablePath(),
        args: [
          PathManager.getMCPStandalonePath(), // Use absolute path instead of relative
          "--agent-id",
          agentId
        ],
        env: PathManager.createEnvironmentWithPath()
      };

      config.mcpServers[serverInfo.name] = serverConfig;

      console.log(`🔧 [Claude Manager] Added server: ${serverInfo.name} -> ${agentId}`);
    }

    console.log('🔧 [Claude Manager] Final config:', JSON.stringify(config, null, 2));
    return config;
  }


  async writeClaudeDesktopConfig(): Promise<string> {
    const config = await this.generateClaudeDesktopConfig();
    const configPath = path.join(os.homedir(), 'Library/Application Support/Claude/claude_desktop_config.json');
    
    try {
      // Ensure directory exists
      await fs.mkdir(path.dirname(configPath), { recursive: true });
      
      // Write config
      await fs.writeFile(configPath, JSON.stringify(config, null, 2));
      
      console.log('✅ Claude Desktop configuration written to:', configPath);
      return configPath;
      
    } catch (error) {
      console.error('Failed to write Claude Desktop config:', error);
      throw error;
    }
  }

  async getMCPServerStatus(): Promise<Array<{agentId: string, name: string, port: number, running: boolean}>> {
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

// Export singleton instance - disabled for now due to circular dependency with AgentManagementService
// TODO: Implement proper dependency injection for ClaudeDesktopManager
// export const claudeDesktopManager = new ClaudeDesktopManager();
