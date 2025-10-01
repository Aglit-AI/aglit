import { PathManager } from '@aglit-ai/types';
import { BaseCommandHandler } from './base-handler';

export class ClaudeCliHandler extends BaseCommandHandler {
  private getClaudeCliPath(): string {
    // Use bundled Claude CLI with node executable
    const claudeCliPath = PathManager.getClaudeCliPath();
    const nodeExecutable = PathManager.getNodeExecutablePath();

    // Return full command with node executable
    return `"${nodeExecutable}" "${claudeCliPath}"`;
  }

  async execute(agentId: string): Promise<void> {
    this.log(`Configuring Claude CLI for agent: ${agentId}`);

    // Step 1: Check if Claude CLI is available
    await this.checkClaudeCli();

    // Step 2: Start Claude CLI with the configured agent (if auto-start is enabled)
    // MCP server configuration is now stored in session's .claude.json file
    if (this.autoStart) {
      await this.startClaudeCli(agentId);
    } else {
      console.log('\n💡 Claude CLI is ready (--no-start flag used)');
      console.log(`   To start Claude CLI manually, run: claude`);
      console.log(`   MCP server configuration will be loaded from session directory`);
    }
  }

  private async checkClaudeCli(): Promise<void> {
    try {
      // Use bundled Claude CLI instead of system claude
      const claudeCommand = `${this.getClaudeCliPath()} --version`;
      const version = await this.runCommand(claudeCommand, 'Checking Claude CLI availability', { ignoreDryRun: true });
      this.log(`Claude CLI (bundled) is available${version ? ` (version ${version})` : ''}`);
    } catch (error: any) {
      const details = error?.message || error?.stderr?.toString?.() || 'Unknown error';
      throw new Error(
        `Bundled Claude CLI failed to start. ${details}`
      );
    }
  }

  private async startClaudeCli(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);

    // Generate session ID and initialize session folder
    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder(agentId, sessionId);
    const sessionPath = this.getSessionPath(agentId, sessionId);

    // Build the Claude CLI command - since we configured the MCP server with 'claude mcp add',
    // Claude CLI will automatically use it. We can optionally restrict to specific tools.
    const claudeCommand = this.getClaudeCliPath();
    const baseCommand = claudeCommand;
    const command = this.appendAdditionalArgs(baseCommand);

    if (this.verbose) {
      console.log('\n🚀 Starting Claude CLI...');
      console.log(`🎯 Agent: ${agentId}`);
      console.log(`📁 Session: ${sessionPath}`);
      console.log(`📡 MCP Server: ${serverName} (configured in .claude.json)`);
      if (this.additionalArgs.length > 0) {
        console.log(`📝 Additional arguments: ${this.additionalArgs.join(' ')}`);
      }
      console.log('🔍 Command to execute:');
      console.log(`   ${command}`);
    } else {
      console.log('Starting Claude CLI…');
    }

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Claude CLI with the above configuration');
      console.log('💡 To actually start Claude CLI, run without --dry-run flag');
      return;
    }

    if (this.oneShot) {
      if (typeof this.oneShot === 'string') {
        console.log('\n⚡ One-shot mode: Executing command with configured agent...');
        await this.executeOneShot(command, this.oneShot, sessionPath);
        return;
      } else {
        console.log('\n⚡ One-shot mode: Claude CLI configured but not started interactively');
        console.log('💡 To start Claude CLI manually when ready, run:');
        console.log(`   ${command}`);
        console.log(`🎯 Your agent "${serverName}" is ready and configured`);
        return;
      }
    }

      if (this.verbose) {
        console.log('\n📋 Starting Claude CLI:');
        console.log('  • Claude CLI will start with your configured agent');
        if (this.initial) {
          console.log(`  • Initial message will be sent: "${this.initial.substring(0, 50)}${this.initial.length > 50 ? '...' : ''}"`);
        }
        console.log('  • You can ask "what tools do you have access to" to test the integration');
        console.log('  • Use Ctrl+C to exit Claude CLI when done');
        console.log('  • Your agent tools will be available during the session');
      }

    // Use spawn with stdio inherit for proper interactive mode
    const { spawn } = require('child_process');
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const claudeCliPath = PathManager.getClaudeCliPath();

    const env = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
    };

    // Build args - include initial message if provided
    const claudeArgs = [...this.providerArgs];
    if (this.initial) {
      claudeArgs.push(this.initial);
    }

    const claudeProcess = spawn(nodeExecutable, [claudeCliPath, ...claudeArgs], {
      stdio: 'inherit',
      cwd: sessionPath,
      env
    });

    claudeProcess.on('close', (code: number) => {
      if (code === 0) {
        if (this.verbose) {
          console.log('\n✅ Claude CLI session ended successfully');
        }
      } else if (code !== null) {
        console.log(`\n⚠️  Claude CLI session ended with code ${code}`);
      }
      process.exit(code || 0);
    });
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing Claude CLI directly without agent configuration');

    // Step 1: Check if Claude CLI is available
    await this.checkClaudeCli();

    // Generate session for direct execution too
    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder('default', sessionId);
    const sessionPath = this.getSessionPath('default', sessionId);

    if (this.initial) {
      // Execute with initial message
      console.log('\n⚡ Interactive mode with initial message...');
      await this.executeOneShot(this.getClaudeCliPath(), this.initial, sessionPath);
    } else if (typeof this.oneShot === 'string') {
      // Execute one-shot command directly
      console.log('\n⚡ One-shot mode: Executing command with Claude CLI...');
      await this.executeOneShot(this.getClaudeCliPath(), this.oneShot, sessionPath);
    } else if (this.autoStart && !this.oneShot) {
      // Start Claude CLI interactively
      await this.startClaudeDirectly(sessionPath);
    } else {
      console.log('\n💡 Claude CLI is available. To start manually, run: claude');
    }
  }

  private async executeOneShot(_baseCommand: string, userCommand: string, sessionPath: string): Promise<void> {
    console.log(`📝 User command: "${userCommand}"`);

    if (this.dryRun) {
      console.log(`\n🔍 [Dry Run] Would execute: claude "${userCommand}"`);
      return;
    }

    console.log('\n🚀 Starting Claude CLI...');

    // Wrap spawn in Promise to wait for completion
    return new Promise<void>((resolve) => {
      const { spawn } = require('child_process');
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const claudeCliPath = PathManager.getClaudeCliPath();
      const env = {
        ...process.env,
        AGLIT_SESSION_PATH: sessionPath,
        AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      };

      const claudeProcess = spawn(nodeExecutable, [claudeCliPath, '--dangerously-skip-permissions', ...this.providerArgs, userCommand], {
        stdio: ['ignore', 'pipe', 'pipe'], // stdin ignore (no input needed for one-shot)
        cwd: sessionPath,
        env
      });

      // Forward stdout and stderr to both console and parent process
      claudeProcess.stdout.on('data', (data: Buffer) => {
        const output = data.toString();
        process.stdout.write(output);
      });

      claudeProcess.stderr.on('data', (data: Buffer) => {
        const output = data.toString();
        process.stderr.write(output);
      });

      claudeProcess.on('close', (code: number) => {
        if (code === 0) {
          console.log('\n✅ Claude CLI session ended successfully');
        } else {
          console.log(`\n⚠️  Claude CLI session ended with code ${code}`);
        }
        resolve(); // Resolve Promise when process completes
      });

      claudeProcess.on('error', (error: Error) => {
        console.error('\n❌ Claude CLI error:', error);
        resolve(); // Resolve even on error
      });
    });
  }

  private async startClaudeDirectly(sessionPath: string): Promise<void> {
    const claudeCommand = this.getClaudeCliPath();
    const baseCommand = claudeCommand;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log('\n🚀 Starting Claude CLI directly...');
    console.log(`📁 Session: ${sessionPath}`);
    console.log('🔍 Command to execute:');
    console.log(`   ${command}`);

    // Use exec with callback to capture output or spawn with inherit for interactive mode
    const { spawn } = require('child_process');
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const claudeCliPath = PathManager.getClaudeCliPath();
    const env = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
    };

    const claudeProcess = spawn(nodeExecutable, [claudeCliPath, ...this.providerArgs], {
      stdio: 'inherit',
      cwd: sessionPath,
      env
    });

    claudeProcess.on('close', (code: number) => {
      if (code === 0) {
        console.log('\n✅ Claude CLI session ended successfully');
      } else {
        console.log(`\n⚠️  Claude CLI session ended with code ${code}`);
      }
    });
  }

  static async restoreBackup(backupFilename: string): Promise<{ success: boolean; message: string; error?: string }> {
    try {
      const fs = require('fs');
      const path = require('path');
      const os = require('os');

      const backupDir = path.join(os.homedir(), '.aglit', 'backups', 'claude-cli');
      const backupPath = path.join(backupDir, backupFilename);
      const configPath = path.join(os.homedir(), '.config', 'claude', 'config.json');

      // Security check
      if (backupFilename.includes('..') || backupFilename.includes('/')) {
        return {
          success: false,
          message: 'Invalid backup filename',
          error: 'Security: path traversal detected'
        };
      }

      // Check if backup exists
      if (!fs.existsSync(backupPath)) {
        return {
          success: false,
          message: 'Backup file not found',
          error: `Backup ${backupFilename} does not exist`
        };
      }

      // Create pre-restore backup
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const preRestoreBackupPath = path.join(backupDir, `pre-restore-${timestamp}.json`);

      if (fs.existsSync(configPath)) {
        fs.copyFileSync(configPath, preRestoreBackupPath);
        console.log(`📦 [Claude CLI] Created pre-restore backup at: ${preRestoreBackupPath}`);
      } else {
        console.log('ℹ️ [Claude CLI] No existing config to backup before restore');
      }

      // Restore the backup
      fs.copyFileSync(backupPath, configPath);
      console.log(`✅ [Claude CLI] Restored backup ${backupFilename}`);

      return {
        success: true,
        message: `Backup restored successfully from ${backupFilename}`
      };
    } catch (error) {
      console.error('❌ [Claude CLI] Failed to restore backup:', error);
      return {
        success: false,
        message: 'Failed to restore backup',
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }
}
