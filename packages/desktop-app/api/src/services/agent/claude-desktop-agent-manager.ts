import { PathManager } from '../../utils/path-manager';
import { ChildProcess, exec } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import { platform } from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { AgentManagementService } from './agent-management-service';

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

export class ClaudeDesktopAgentManager {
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

    console.log(
      '🔧 [Claude Manager] Found agents:',
      agents.map(a => ({ id: a.id, name: a.name }))
    );

    agents.forEach((agent, index) => {
      const serverInfo: MCPServerProcess = {
        agentId: agent.id,
        port: this.basePort, // All agents use the same backend port
        process: null,
        name: agent.name || agent.id,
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
        error: 'Unsupported platform',
      };
    }

    console.log('🔄 [Claude Manager] Attempting to restart Claude Desktop...');

    // Try methods in order of preference
    const methods = [
      { name: 'applescript' as const, method: this.tryAppleScriptRestart.bind(this) },
      { name: 'process' as const, method: this.tryProcessRestart.bind(this) },
      { name: 'shell' as const, method: this.tryShellRestart.bind(this) },
    ];

    for (const { name, method } of methods) {
      try {
        console.log(`🔄 [Claude Manager] Trying ${name} method...`);
        const success = await method();
        if (success) {
          console.log(
            `✅ [Claude Manager] Successfully restarted Claude Desktop using ${name} method`
          );
          return {
            success: true,
            method: name,
            message: `Claude Desktop restarted successfully using ${name} method`,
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
      error: 'All restart methods failed',
    };
  }

  /**
   * Method 1: Use AppleScript to gracefully quit and restart Claude Desktop
   * This is the most user-friendly approach
   */
  private async tryAppleScriptRestart(): Promise<boolean> {
    try {
      // First, check if Claude is running
      const { stdout: runningCheck } = await execAsync(
        `osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`
      );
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
      const { stdout: startCheck } = await execAsync(
        `osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`
      );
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
      const { stdout } = await execAsync(
        `ps aux | grep -i "Claude.app/Contents/MacOS/Claude" | grep -v grep`
      );

      if (stdout.trim()) {
        // Extract PIDs
        const lines = stdout.trim().split('\n');
        const pids = lines
          .map(line => {
            const parts = line.trim().split(/\s+/);
            return parts[1]; // PID is second column
          })
          .filter(pid => pid && !isNaN(parseInt(pid)));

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
      const { stdout: checkResult } = await execAsync(
        `ps aux | grep -i "Claude.app/Contents/MacOS/Claude" | grep -v grep`
      );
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
      const { stdout } = await execAsync(
        `ps aux | grep -i "Claude.app/Contents/MacOS/Claude" | grep -v grep`
      );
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

      const { stdout } = await execAsync(
        `osascript -e 'tell application "System Events" to (name of processes) contains "Claude"'`
      );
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
      mcpServers: {} as any,
    };

    console.log('🔧 [Claude Manager] Generating config:', {
      mcpServersCount: this.mcpServers.size,
      serverEntries: Array.from(this.mcpServers.entries()).map(([id, info]) => ({
        id,
        name: info.name,
      })),
    });

    for (const [agentId, serverInfo] of this.mcpServers) {
      const serverConfig = {
        command: PathManager.getNodeExecutablePath(),
        args: [
          PathManager.getMCPStandalonePath(), // Use absolute path instead of relative
          '--agent-id',
          agentId,
        ],
        env: PathManager.createEnvironmentWithPath(),
      };

      config.mcpServers[serverInfo.name] = serverConfig;

      console.log(`🔧 [Claude Manager] Added server: ${serverInfo.name} -> ${agentId}`);
    }

    console.log('🔧 [Claude Manager] Final config:', JSON.stringify(config, null, 2));
    return config;
  }

  async writeClaudeDesktopConfig(): Promise<string> {
    const config = await this.generateClaudeDesktopConfig();
    const configPath = path.join(
      os.homedir(),
      'Library/Application Support/Claude/claude_desktop_config.json'
    );
    const nextConfigContent = JSON.stringify(config, null, 2);

    let existingContent: string | null = null;
    let configurationChanged = true;

    try {
      existingContent = await fs.readFile(configPath, 'utf8');
      configurationChanged = existingContent.trim() !== nextConfigContent.trim();
    } catch {
      configurationChanged = true;
    }

    try {
      // Backup existing config to ~/.aglit-ai/backups/claude-desktop
      const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'claude-desktop');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDir, `claude_desktop_config.backup.${timestamp}.json`);

      // Check if config exists and back it up
      try {
        await fs.access(configPath);
        if (!configurationChanged) {
          console.log('ℹ️ [Claude Manager] Claude Desktop config unchanged, skipping backup/write');
          return configPath;
        }
        // Config exists, create backup
        await fs.mkdir(backupDir, { recursive: true });
        await fs.copyFile(configPath, backupPath);
        console.log(`✅ [Claude Manager] Backed up existing config to: ${backupPath}`);
      } catch (error) {
        if (configurationChanged) {
          // Config doesn't exist or can't be read - that's okay for first-time setup
          console.log(
            'ℹ️ [Claude Manager] No existing config found to backup (this is normal for first-time setup)'
          );
        } else {
          console.log(
            'ℹ️ [Claude Manager] Config unchanged and original not accessible; skipping write.'
          );
          return configPath;
        }
      }

      // Ensure directory exists
      await fs.mkdir(path.dirname(configPath), { recursive: true });

      // Write new config (this replaces all existing MCP servers with Aglit agents)
      await fs.writeFile(configPath, nextConfigContent);

      console.log('✅ [Claude Manager] Claude Desktop configuration written to:', configPath);
      console.log(
        'ℹ️ [Claude Manager] All previous MCP servers have been replaced with Aglit agents'
      );
      return configPath;
    } catch (error) {
      console.error('❌ [Claude Manager] Failed to write Claude Desktop config:', error);
      throw error;
    }
  }

  async getMCPServerStatus(): Promise<
    Array<{ agentId: string; name: string; port: number; running: boolean }>
  > {
    // Ensure MCP servers are initialized
    if (this.mcpServers.size === 0) {
      await this.initializeMCPServers();
    }

    return Array.from(this.mcpServers.entries()).map(([agentId, info]) => ({
      agentId,
      name: info.name,
      port: info.port,
      running: !!info.process,
    }));
  }

  async restoreBackup(
    backupFilename: string
  ): Promise<{ success: boolean; message: string; error?: string }> {
    try {
      const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'claude-desktop');
      const backupPath = path.join(backupDir, backupFilename);
      const configPath = path.join(
        os.homedir(),
        'Library/Application Support/Claude/claude_desktop_config.json'
      );

      // Security check
      if (backupFilename.includes('..') || backupFilename.includes('/')) {
        return {
          success: false,
          message: 'Invalid backup filename',
          error: 'Security: path traversal detected',
        };
      }

      // Check if backup exists
      try {
        await fs.access(backupPath);
      } catch {
        return {
          success: false,
          message: 'Backup file not found',
          error: `Backup ${backupFilename} does not exist`,
        };
      }

      // Create pre-restore backup
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const preRestoreBackupPath = path.join(backupDir, `pre-restore-${timestamp}.json`);

      try {
        await fs.access(configPath);
        await fs.copyFile(configPath, preRestoreBackupPath);
        console.log(`📦 [Claude Manager] Created pre-restore backup at: ${preRestoreBackupPath}`);
      } catch {
        console.log('ℹ️ [Claude Manager] No existing config to backup before restore');
      }

      // Restore the backup
      await fs.copyFile(backupPath, configPath);
      console.log(`✅ [Claude Manager] Restored backup ${backupFilename}`);

      return {
        success: true,
        message: `Backup restored successfully from ${backupFilename}`,
      };
    } catch (error) {
      console.error('❌ [Claude Manager] Failed to restore backup:', error);
      return {
        success: false,
        message: 'Failed to restore backup',
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }
}
