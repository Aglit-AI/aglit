import { PathManager } from '@aglit-ai/types';
import { BaseCommandHandler } from './base-handler';
import { openTerminalWindow } from '../utils/terminal-launcher';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

export class ClaudeCliHandler extends BaseCommandHandler {
  protected provider = 'claude';

  private getClaudeCliPath(): string {
    // Use bundled Claude CLI with node executable
    const claudeCliPath = PathManager.getClaudeCliPath();
    const nodeExecutable = PathManager.getNodeExecutablePath();

    // Return full command with node executable
    return `"${nodeExecutable}" "${claudeCliPath}"`;
  }

  async execute(agentId: string): Promise<void> {
    // Suppress logging in one-shot mode
    if (!this.oneShot) {
      this.log(`Configuring Claude CLI for agent: ${agentId}`);
    }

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

    // Check if agent requires container isolation
    const needsContainer = await this.requiresContainer(agentId);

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
      if (needsContainer) {
        console.log(`🫙 Execution Mode: Podman container (sandboxed)`);
      } else {
        console.log(`⚡ Execution Mode: Unrestricted (direct spawn)`);
      }
      if (this.additionalArgs.length > 0) {
        console.log(`📝 Additional arguments: ${this.additionalArgs.join(' ')}`);
      }
      console.log('🔍 Command to execute:');
      console.log(`   ${command}`);
    } else if (!this.oneShot) {
      // Only log "Starting Claude CLI..." if NOT in one-shot mode
      if (needsContainer) {
        console.log('🫙 Starting Claude CLI in sandboxed Podman container...');
      } else {
        console.log('Starting Claude CLI…');
      }
    }

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Claude CLI with the above configuration');
      console.log('💡 To actually start Claude CLI, run without --dry-run flag');
      return;
    }

    if (this.oneShot) {
        if (typeof this.oneShot === 'string') {
          // Suppress one-shot mode banner - go straight to execution
          await this.executeOneShot(command, this.oneShot, sessionPath, sessionId);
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
        if (needsContainer) {
          console.log('  • 🫙 Running in sandboxed Podman container for security');
        }
        if (this.initial) {
          console.log(`  • Initial message will be sent: "${this.initial.substring(0, 50)}${this.initial.length > 50 ? '...' : ''}"`);
        }
        console.log('  • You can ask "what tools do you have access to" to test the integration');
        console.log('  • Use Ctrl+C to exit Claude CLI when done');
        console.log('  • Your agent tools will be available during the session');
      } else if (needsContainer) {
        console.log('🫙 Starting Claude CLI in sandboxed Podman container...');
      }

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const claudeCliPath = PathManager.getClaudeCliPath();

    const env = this.getCommandEnvironment({
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
    });

    // Build conversation history prefill for resume
    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);
    const messageParts = [conversationPrefill, this.initial]
      .filter((value): value is string => Boolean(value && value.trim()));
    const initialMessage = messageParts.length > 0 ? messageParts.join('\n\n---\n\n') : undefined;

    // Build args - don't pass session-id, we manage conversation history manually
    const claudeArgs = [...this.providerArgs];

    if (initialMessage) {
      claudeArgs.push(initialMessage);
      // Log the initial user message to conversation history
      await this.logUserMessage(sessionPath, initialMessage, agentId);
    }

    // Use current working directory for CLI execution, session path only for storage
    const workingDirectory = process.cwd();

    if (needsContainer) {
      // Container mode: Use backend terminal profile launch API
      // This ensures all security settings (read-only dirs, allowed commands, etc.) are enforced
      console.log(`\n🫙 Launching Claude CLI in sandboxed Podman container...`);

      try {
        const agentConfig = await this.getAgentConfig(agentId);
        const terminalProfileId = agentConfig?.securityConfig?.terminalProfileId;

        if (!terminalProfileId) {
          throw new Error(`Agent ${agentId} requires container but has no terminal profile configured`);
        }

        // Build the Claude CLI command to run in the terminal
        const claudeCliCommand = `${nodeExecutable} ${claudeCliPath} ${claudeArgs.join(' ')}`;

        // Use the backend API to launch the terminal with proper security
        const apiUrl = process.env.AGLIT_API_URL || 'http://localhost:49117';
        const response = await fetch(`${apiUrl}/terminals/profiles/${terminalProfileId}/launch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: agentId,
            executionMode: 'container',
            autoRunCommand: claudeCliCommand
          })
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.message || 'Failed to launch terminal');
        }

        const result = await response.json();

        console.log(`✅ Container terminal launched successfully`);
        console.log(`📁 Session: ${result.session?.sessionId || sessionId}`);
        console.log(`🛡️  Security enforced:`);
        if (result.securitySettings?.allowedCommands) {
          console.log(`   - Allowed commands: ${result.securitySettings.allowedCommands.join(', ')}`);
        }
        if (result.securitySettings?.allowedReadDirectories) {
          console.log(`   - Read directories: ${result.securitySettings.allowedReadDirectories.join(', ')}`);
        }
        if (result.securitySettings?.allowedWriteDirectories) {
          console.log(`   - Write directories: ${result.securitySettings.allowedWriteDirectories.join(', ')}`);
        }

        // Container launched successfully, return early
        return;
      } catch (error) {
        console.error(`❌ Failed to launch container terminal: ${error}`);
        console.error(`   Falling back to unrestricted mode...`);
        // Fall through to unrestricted mode
      }
    }

    // Unrestricted mode: Spawn process directly
    {
      const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
      const sandboxReadDirs = this.getSandboxReadOnlyDirectories([claudeCliPath]);
      const { child: claudeProcess } = await this.spawnSandboxedProcess(
        nodeExecutable,
        [claudeCliPath, ...claudeArgs],
        {
          stdio: 'inherit',
          cwd: workingDirectory,
          env
        },
        sandboxWriteDirs,
        sandboxReadDirs
      );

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
      await this.executeOneShot(this.getClaudeCliPath(), this.initial, sessionPath, sessionId);
    } else if (typeof this.oneShot === 'string') {
      // Execute one-shot command directly
      console.log('\n⚡ One-shot mode: Executing command with Claude CLI...');
      await this.executeOneShot(this.getClaudeCliPath(), this.oneShot, sessionPath, sessionId);
    } else if (this.autoStart && !this.oneShot) {
      // Start Claude CLI interactively
      await this.startClaudeDirectly(sessionPath, sessionId);
    } else {
      console.log('\n💡 Claude CLI is available. To start manually, run: claude');
    }
  }

  private async executeOneShot(_baseCommand: string, userCommand: string, sessionPath: string, sessionId: string): Promise<void> {
    // Suppress all logging in one-shot mode for clean output
    if (this.dryRun) {
      console.log(`\n🔍 [Dry Run] Would execute: claude "${userCommand}"`);
      return;
    }

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const claudeCliPath = PathManager.getClaudeCliPath();
    const env = this.getCommandEnvironment({
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
    });

    const workingDirectory = process.cwd();

    // Build conversation history prefill for resume
    const useRawPrompt = process.env.AGLIT_ONE_SHOT_RAW_PROMPT === '1';
    const forceJsonOutput = process.env.AGLIT_ONE_SHOT_JSON === '1';
    const conversationPrefill = useRawPrompt ? null : this.buildConversationHistoryPrefill(sessionPath);
    const combinedPrompt = useRawPrompt
      ? userCommand
      : conversationPrefill
        ? `${conversationPrefill}\n\nNew request: ${userCommand}`
        : userCommand;

    if (!useRawPrompt) {
      // Log the combined message to conversation history
      await this.logUserMessage(sessionPath, combinedPrompt);
    }

    // Don't pass session-id - we manage conversation history manually via text prefill
    const args = [
      claudeCliPath,
      ...(forceJsonOutput ? ['--print', '--output-format', 'stream-json', '--verbose'] : []),
      '--dangerously-skip-permissions',
      ...this.providerArgs,
      combinedPrompt
    ];

    const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([claudeCliPath]);

    if (this.headless) {
      const pty = require('node-pty');
      const columns = Number(process.stdout?.columns) || Number(process.env.COLUMNS) || 120;
      const rows = Number(process.stdout?.rows) || Number(process.env.LINES) || 30;

      await new Promise<void>((resolve) => {
        const ptyProcess = pty.spawn(nodeExecutable, args, {
          cwd: workingDirectory,
          env,
          cols: columns,
          rows,
          name: 'xterm-256color'
        });

        ptyProcess.onData((chunk: string) => {
          process.stdout.write(chunk);
        });

        ptyProcess.onExit(async () => {
          await this.removeBypassPermissionsFlag(sessionPath);
          resolve();
        });

        ptyProcess.on('error', async () => {
          await this.removeBypassPermissionsFlag(sessionPath);
          resolve();
        });
      });

      return;
    }

    const { child: claudeProcess } = await this.spawnSandboxedProcess(
      nodeExecutable,
      args,
      {
        stdio: 'inherit',
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs
    );

    await new Promise<void>((resolve) => {
      claudeProcess.on('close', async () => {
        await this.removeBypassPermissionsFlag(sessionPath);
        resolve();
      });

      claudeProcess.on('error', async () => {
        await this.removeBypassPermissionsFlag(sessionPath);
        resolve();
      });
    });
  }

  private buildConversationHistoryPrefill(sessionPath: string, maxEntries: number = 20): string | null {
    const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');

    try {
      if (!fs.existsSync(conversationLogPath)) {
        return null;
      }

      const raw = fs.readFileSync(conversationLogPath, 'utf-8').trim();
      if (!raw) {
        return null;
      }

      const lines = raw.split(/\r?\n/).slice(-maxEntries);
      const transcriptParts: string[] = [];

      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }

        try {
          const entry = JSON.parse(line);
          if (!entry || typeof entry !== 'object') {
            continue;
          }

          const role = typeof entry.role === 'string' ? entry.role.toLowerCase() : '';
          const roleLabel = role === 'assistant' ? 'Assistant' : role === 'user' ? 'User' : 'System';

          let content = '';
          if (typeof entry.content === 'string') {
            content = entry.content;
          } else if (Array.isArray(entry.content)) {
            content = entry.content
              .map((chunk: any) => (typeof chunk?.text === 'string' ? chunk.text : ''))
              .filter(Boolean)
              .join('\n');
          }

          if (!content.trim()) {
            continue;
          }

          transcriptParts.push(`${roleLabel}: ${content}`);
        } catch (parseError) {
          this.warn(`Failed to parse conversation history line: ${parseError instanceof Error ? parseError.message : parseError}`);
        }
      }

      if (transcriptParts.length === 0) {
        return null;
      }

      const transcript = transcriptParts.join('\n');
      return [
        'You are resuming an ongoing Aglit Claude session.',
        'Use the following conversation transcript to continue seamlessly:',
        '',
        transcript,
        '',
        'Continue the conversation naturally from this context.'
      ].join('\n');
    } catch (error) {
      this.warn(`Failed to build Claude conversation prefill: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private async startClaudeDirectly(sessionPath: string, sessionId: string): Promise<void> {
    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);
    const messageParts = [conversationPrefill, this.initial]
      .filter((value): value is string => Boolean(value && value.trim()));
    const initialMessage = messageParts.length > 0 ? messageParts.join('\n\n---\n\n') : undefined;

    console.log('\n🚀 Starting Claude CLI directly...');
    if (conversationPrefill) {
      console.log('⚡ Resuming with conversation history.');
    }
    console.log(`📁 Session: ${sessionPath}`);

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const claudeCliPath = PathManager.getClaudeCliPath();
    const env = this.getCommandEnvironment({
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
    });

    // Use current working directory for CLI execution, session path only for storage
    const workingDirectory = process.cwd();
    // Don't pass session-id - we manage conversation history manually via text prefill
    const claudeArgs = [...this.providerArgs];

    // Add initial message if we have conversation history or initial message
    if (initialMessage) {
      claudeArgs.push(initialMessage);
      // Log the initial message to conversation history
      await this.logUserMessage(sessionPath, initialMessage);
    }

    const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([claudeCliPath]);
    const { child: claudeProcess } = await this.spawnSandboxedProcess(
      nodeExecutable,
      [claudeCliPath, ...claudeArgs],
      {
        stdio: 'inherit',
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs
    );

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

      const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'claude-cli');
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
