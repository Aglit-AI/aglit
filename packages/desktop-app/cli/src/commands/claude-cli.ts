import { PathManager } from '@aglit-ai/types';
import { BaseCommandHandler } from './base-handler';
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
    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder(agentId, sessionId);
    const sessionPath = this.getSessionPath(agentId, sessionId);
    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Claude CLI with the current configuration');
      console.log(`   Agent: ${agentId}`);
      console.log(`   Session ID: ${sessionId}`);
      console.log(`   Session Path: ${sessionPath}`);
      return;
    }

    if (typeof this.oneShot === 'string') {
      await this.executeOneShot(this.oneShot, sessionPath, sessionId, agentId, conversationPrefill);
      return;
    }

    if (this.oneShot) {
      console.log('\n⚡ One-shot mode enabled but no prompt provided.');
      console.log('   Supply --one-shot "<prompt>" to execute without launching the interactive CLI.');
      return;
    }

    const env = this.prepareProviderEnv(agentId, sessionId, sessionPath);

    if (this.initial && this.initial.trim()) {
      await this.logUserMessage(sessionPath, this.initial, agentId);
    }

    if (this.verbose) {
      console.log('\n🚀 Starting Claude CLI through provider invocation service...');
      console.log(`  • Agent: ${agentId}`);
      console.log(`  • Session ID: ${sessionId}`);
      console.log(`  • Session Path: ${sessionPath}`);
      if (conversationPrefill) {
        console.log('  • Conversation history detected; logs are available in the session folder.');
      }
      if (this.initial) {
        console.log('  • Initial message captured (not auto-sent).');
      }
      if (this.providerArgs.length > 0) {
        console.log(`  • Additional Claude CLI args: ${this.providerArgs.join(' ')}`);
      }
    } else {
      console.log('Starting Claude CLI…');
    }

    const { code, signal } = await this.runInteractiveProviderSession(
      {
        provider: 'claude',
        agentId,
        sessionId,
        sessionPath,
        providerArgs: this.providerArgs,
        workingDirectory: process.cwd(),
        additionalEnv: this.sanitizeEnv(env)
      }
    );

    if (code === 0) {
      if (this.verbose) {
        console.log('\n✅ Claude CLI session finished successfully');
      }
    } else {
      const status = code !== null ? `code ${code}` : signal ? `signal ${signal}` : 'unknown status';
      console.log(`\n⚠️ Claude CLI session ended with ${status}`);
    }

    process.exit(code ?? 0);
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing Claude CLI directly without agent configuration');

    await this.checkClaudeCli();

    if (this.autoStart || typeof this.oneShot === 'string' || this.initial) {
      await this.startClaudeCli('default');
    } else {
      console.log('\n💡 Claude CLI is available. To start manually, run: claude');
    }
  }

  private async executeOneShot(
    userCommand: string,
    sessionPath: string,
    sessionId: string,
    agentId: string,
    conversationPrefill?: string | null
  ): Promise<void> {
    if (this.dryRun) {
      console.log(`\n🔍 [Dry Run] Would execute: claude "${userCommand}"`);
      return;
    }

    const env = this.prepareProviderEnv(agentId, sessionId, sessionPath);
    const effectivePrefill = conversationPrefill ?? this.buildConversationHistoryPrefill(sessionPath);
    const combinedPrompt = effectivePrefill
      ? `${effectivePrefill}\n\nNew request: ${userCommand}`
      : userCommand;

    await this.logUserMessage(sessionPath, combinedPrompt, agentId);

    const handle = await this.startProviderInvocation({
      provider: 'claude',
      agentId,
      sessionId,
      sessionPath,
      prompt: combinedPrompt,
      providerArgs: this.providerArgs,
      workingDirectory: process.cwd(),
      additionalEnv: this.sanitizeEnv(env)
    });

    handle.stdout.on('data', (chunk: string | Buffer) => {
      process.stdout.write(chunk.toString());
    });

    handle.stderr.on('data', (chunk: string | Buffer) => {
      process.stderr.write(chunk.toString());
    });

    await new Promise<void>((resolve) => {
      handle.onExit(async () => {
        await this.removeBypassPermissionsFlag(sessionPath);
        await handle.cleanup().catch(error => {
          console.warn('⚠️  Failed to cleanup Claude invocation:', error);
        });
        resolve();
      });
    });
  }

  private prepareProviderEnv(agentId: string, sessionId: string, sessionPath: string): Record<string, string> {
    const sourceEnv = this.commandEnv ?? process.env;
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(sourceEnv)) {
      if (typeof value === 'string') {
        env[key] = value;
      }
    }

    env.AGLIT_SESSION_ID = sessionId;
    env.AGLIT_SESSION_PATH = sessionPath;
    env.AGLIT_SESSION_PATH_OVERRIDE = sessionPath;
    env.AGLIT_AGENT_ID = agentId;
    env.AGLIT_CLI_SOURCE = 'aglit-cli';
    env.CLAUDE_SESSION_ID = sessionId;
    env.CLAUDE_SESSION_PATH = sessionPath;

    if (this.initial && this.initial.trim()) {
      env.CLAUDE_INITIAL_MESSAGE = this.initial;
    } else {
      delete env.CLAUDE_INITIAL_MESSAGE;
    }

    this.commandEnv = env;
    return env;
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
