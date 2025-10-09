import { PathManager } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { BaseCommandHandler } from './base-handler';

export class CodexCliHandler extends BaseCommandHandler {
  protected provider = 'codex';

  private getCodexCliPath(): string {
    // Use bundled Codex CLI with node executable
    const codexCliPath = PathManager.getCodexCliPath();
    const nodeExecutable = PathManager.getNodeExecutablePath();

    // Return full command with node executable
    return `"${nodeExecutable}" "${codexCliPath}"`;
  }
  async execute(agentId: string): Promise<void> {
    // Suppress logging in one-shot mode
    if (!this.oneShot) {
      this.log(`Configuring Codex CLI for agent: ${agentId}`);
    }

    // Step 1: Check if Codex CLI is available
    await this.checkCodexCli();

    // Step 2: Remove all existing MCP servers (more robust than just aglit- prefixed)
    await this.removeExistingServers();

    // Step 3: Add this agent with bundled Node.js
    await this.addAgentServer(agentId);

    // Step 4: Verify configuration
    await this.verifyConfiguration(agentId);

    // Step 5: Start Codex CLI with the configured agent (if auto-start is enabled)
    if (this.autoStart) {
      await this.startCodexCli(agentId);
    } else {
      console.log('\n💡 Codex CLI configured but not started (--no-start flag used)');
      console.log(`   To start Codex CLI manually, run: codex`);
      console.log(`   Your agent "${this.generateServerName(agentId)}" will be available automatically`);
    }
  }

  private async checkCodexCli(): Promise<void> {
    try {
      // Use bundled Codex CLI instead of system codex
      const codexCommand = `${this.getCodexCliPath()} --version`;
      const version = await this.runCommand(codexCommand, 'Checking Codex CLI availability', { ignoreDryRun: true });
      this.log(`Codex CLI (bundled) is available${version ? ` (version ${version})` : ''}`);
    } catch (error: any) {
      const details = error?.message || error?.stderr?.toString?.() || 'Unknown error';
      throw new Error(
        `Bundled Codex CLI failed to start. ${details}`
      );
    }
  }

  private async removeExistingServers(): Promise<void> {
    this.log('Backing up and removing all existing MCP servers for clean setup');
    this.normalizeCodexConfig();

    try {
      if (!this.dryRun) {
        await this.backupExistingServers('codex');
      }

      const fs = require('fs');
      const path = require('path');
      const os = require('os');

      // Backup the current config to ~/.aglit-ai/backups/codex-cli
      const configPath = path.join(os.homedir(), '.config', 'codex', 'config.json');
      const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'codex-cli');
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDir, `config.backup.${timestamp}.json`);

      if (fs.existsSync(configPath)) {
        // Ensure backup directory exists
        fs.mkdirSync(backupDir, { recursive: true });

        // Copy config to backup location
        fs.copyFileSync(configPath, backupPath);
        this.log(`✅ Backed up config to: ${backupPath}`);

        try {
          const configRaw = fs.readFileSync(configPath, 'utf-8');
          const parsed = JSON.parse(configRaw || '{}');
          if (parsed && typeof parsed === 'object') {
            const servers = parsed.mcpServers && typeof parsed.mcpServers === 'object'
              ? parsed.mcpServers
              : {};
            const entries = Object.entries(servers as Record<string, any>);
            if (entries.length > 0) {
              const cleaned: Record<string, any> = {};
              let removedCount = 0;
              for (const [name, definition] of entries) {
                const commandPath = definition?.command;
                const shouldDrop = typeof commandPath !== 'string'
                  || !fs.existsSync(commandPath);
                if (shouldDrop) {
                  removedCount++;
                  continue;
                }
                cleaned[name] = definition;
              }
              if (removedCount > 0) {
                parsed.mcpServers = cleaned;
                fs.writeFileSync(configPath, JSON.stringify(parsed, null, 2), 'utf-8');
                this.log(`🧹 Cleared ${removedCount} stale Codex MCP entries from config.json`);
              }
            }
          }
        } catch (configError) {
          this.warn(`Failed to sanitize Codex config automatically: ${configError instanceof Error ? configError.message : configError}`);
        }
      } else {
        this.log('No existing Codex CLI config found to backup');
      }

      // Get list of ALL MCP servers and remove them
      const codexCommand = this.getCodexCliPath();
      let removedViaJson = false;

      try {
        const listJson = await this.runCommand(`${codexCommand} mcp list --json`, 'Listing existing MCP servers (JSON)');
        const parsed = JSON.parse(listJson || '[]');
        const servers: string[] = Array.isArray(parsed)
          ? parsed.map((entry: any) => entry?.name).filter(Boolean)
          : Array.isArray(parsed?.servers)
            ? parsed.servers.map((entry: any) => entry?.name).filter(Boolean)
            : [];

        for (const serverName of servers) {
          await this.runCommand(`${codexCommand} mcp remove "${serverName}"`, `Removing MCP server ${serverName}`);
        }

        if (servers.length > 0) {
          this.log(`Removed ${servers.length} MCP servers via JSON list`);
        } else {
          this.log('No MCP servers found via JSON list');
        }

        removedViaJson = true;
      } catch (jsonError) {
        this.warn(`Falling back to legacy MCP removal: ${jsonError instanceof Error ? jsonError.message : jsonError}`);
      }

      if (!removedViaJson) {
        const listCommand = `${codexCommand} mcp list | awk 'NR>1 && $1 ~ /:$/ {gsub(/:$/, "", $1); print $1}' | while read -r server; do
  ${codexCommand} mcp remove "$server"
done`;

        await this.runCommand(listCommand, 'Removing all existing MCP servers');
        this.log('Successfully removed all existing MCP servers (legacy mode)');
      }
    } catch (error) {
      this.warn('Failed to remove existing servers (this may be normal if no servers exist)');
    }
  }

  private async addAgentServer(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);
    const nodeExecutable = this.installationInfo.nodeExecutablePath || 'node';
    const mcpServerPath = this.installationInfo.mcpStandalonePath ||
      this.installationInfo.mcpStandaloneRelativePath ||
      'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';

    this.log(`Adding agent server: ${serverName}`);
    this.log(`Using Node.js: ${nodeExecutable}`);
    this.log(`Using MCP server: ${mcpServerPath}`);

    if (this.additionalArgs.length > 0) {
      this.log(`Additional Codex CLI arguments: ${this.additionalArgs.join(' ')}`);
    }

    const codexCommand = this.getCodexCliPath();
    const baseCommand = `${codexCommand} mcp add ${serverName} "${nodeExecutable}" -- "${mcpServerPath}" --agent-id ${agentId}`;
    const addCommand = this.appendAdditionalArgs(baseCommand, false);

    await this.runCommand(addCommand, `Adding agent ${agentId} as ${serverName}`);
    this.ensureCodexConfigSync({ serverName, agentId, nodeExecutable, mcpServerPath });
    this.log(`Successfully added agent server: ${serverName}`);
  }

  private ensureCodexConfigSync(params: { serverName: string; agentId: string; nodeExecutable: string; mcpServerPath: string }): void {
    const { serverName, agentId, nodeExecutable, mcpServerPath } = params;
    try {
      const codexDir = path.join(os.homedir(), '.codex');
      const configPath = path.join(codexDir, 'config.toml');
      const resolvedNodePath = path.resolve(nodeExecutable);
      const resolvedServerPath = path.isAbsolute(mcpServerPath)
        ? mcpServerPath
        : path.resolve(mcpServerPath);

      if (!fs.existsSync(codexDir)) {
        fs.mkdirSync(codexDir, { recursive: true });
      }
      if (!fs.existsSync(configPath)) {
        fs.writeFileSync(configPath, '', 'utf8');
      }

      const original = fs.readFileSync(configPath, 'utf8');
      const normalizedOriginal = original
        .replace(/\r\n/g, '\n')
        .replace(/\\n/g, '\n');
      const escapedName = serverName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const sectionRegex = new RegExp(`(\\[mcp_servers\\.${escapedName}\\][\\s\\S]*?)(?=\\n\\[|$)`, 'm');
      const cleaned = normalizedOriginal.replace(sectionRegex, '').replace(/\n{3,}/g, '\n\n');

      const escapedNode = resolvedNodePath.replace(/\\/g, '\\\\');
      const escapedServer = resolvedServerPath.replace(/\\/g, '\\\\');
      const canonicalSection = `[mcp_servers.${serverName}]\ncommand = "${escapedNode}"\nargs = ["--", "${escapedServer}", "--agent-id", "${agentId}"]\nstartup_timeout_sec = 45\ntool_timeout_sec = 300\n`;

      const trimmed = cleaned.trimEnd();
      const separator = trimmed.length === 0 ? '' : (trimmed.endsWith('\n\n') ? '' : '\n\n');
      const updated = `${trimmed}${separator}${canonicalSection}`.replace(/^\n+/, '');

      fs.writeFileSync(configPath, updated.endsWith('\n') ? updated : `${updated}\n`, 'utf8');
      if (this.verbose) {
        this.log(`Synced Codex MCP configuration for ${serverName}`);
      }
    } catch (error) {
      this.warn(`Failed to sync Codex MCP configuration: ${error instanceof Error ? error.message : error}`);
    }
  }

  private normalizeCodexConfig(): void {
    try {
      const configPath = path.join(os.homedir(), '.codex', 'config.toml');
      if (!fs.existsSync(configPath)) {
        return;
      }
      const content = fs.readFileSync(configPath, 'utf8');
      if (!content.includes('\\n')) {
        return;
      }
      const normalized = content.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
      if (normalized !== content) {
        fs.writeFileSync(configPath, normalized, 'utf8');
      }
    } catch (error) {
      if (this.verbose) {
        console.warn(`⚠️  [${this.constructor.name}] Failed to normalize Codex config:`, error);
      }
    }
  }

  private async verifyConfiguration(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);

    try {
      const codexCommand = this.getCodexCliPath();
      const listOutput = await this.runCommand(`${codexCommand} mcp list`, 'Verifying configuration');

      if (listOutput.includes(serverName)) {
        if (/✓\s+Connected/.test(listOutput)) {
          this.log(`✅ Agent ${agentId} successfully configured as ${serverName}`);
        } else if (/✗/.test(listOutput)) {
          this.warn(`Agent ${agentId} reported a connection issue. Run 'codex mcp list' for details.`);
        } else {
          this.log(`Agent ${agentId} registered as ${serverName}`);
        }
      } else {
        this.warn(`Agent ${agentId} may not be properly configured. Check 'codex mcp list' output.`);
      }
    } catch (error) {
      this.warn('Could not verify configuration (Codex CLI may still be working)');
    }

    // Provide usage instructions
    if (this.verbose) {
      console.log('\n📋 Usage Instructions:');
      console.log('  1. Make sure Codex CLI MCP beta is enabled in OpenAI settings');
      console.log('  2. Run commands from the project directory for proper path resolution');
      console.log(`  3. The agent is now available as "${serverName}" in Codex CLI`);
      console.log('  4. Test with: codex mcp list');
    }
  }

  private async startCodexCli(agentId: string): Promise<void> {
    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder(agentId, sessionId);
    const sessionPath = this.getSessionPath(agentId, sessionId);

    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Codex CLI with the current configuration');
      console.log(`   Agent: ${agentId}`);
      console.log(`   Session ID: ${sessionId}`);
      console.log(`   Session Path: ${sessionPath}`);
      return;
    }

    const hasInteractiveTty = Boolean(process.stdin?.isTTY && process.stdout?.isTTY);
    if (!hasInteractiveTty) {
      this.warn('Interactive TTY not detected. Falling back to basic streaming mode (no cursor control).');
    }

    if (this.oneShot) {
      if (typeof this.oneShot === 'string') {
        await this.executeOneShot(this.oneShot, sessionPath, sessionId, agentId, conversationPrefill);
      } else {
        console.log('\n⚡ One-shot mode enabled but no prompt provided.');
        console.log('   Supply --one-shot "<prompt>" to execute without launching the interactive CLI.');
      }
      return;
    }

    const env = this.prepareProviderEnv(agentId, sessionId, sessionPath);

    if (this.initial && this.initial.trim()) {
      await this.logUserMessage(sessionPath, this.initial, agentId);
    }

    if (this.verbose) {
      console.log('\n🚀 Starting Codex CLI through provider invocation service...');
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
        console.log(`  • Additional Codex CLI args: ${this.providerArgs.join(' ')}`);
      }
    } else {
      console.log('Starting Codex CLI…');
    }

    const { code, signal } = await this.runInteractiveProviderSession({
      provider: 'codex',
      agentId,
      sessionId,
      sessionPath,
      providerArgs: this.providerArgs,
      workingDirectory: process.cwd(),
      additionalEnv: this.sanitizeEnv(env)
    });

    if (code === 0) {
      if (this.verbose) {
        console.log('\n✅ Codex CLI session finished successfully');
      }
    } else {
      const status = code !== null ? `code ${code}` : signal ? `signal ${signal}` : 'unknown status';
      console.log(`\n⚠️ Codex CLI session ended with ${status}`);
    }

    process.exit(code ?? 0);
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
    env.CODEX_SESSION_ID = sessionId;
    env.CODEX_SESSION_PATH = sessionPath;
    if (env.TERM === 'dumb') {
      delete env.TERM;
    }
    env.TERM ??= process.env.TERM && process.env.TERM !== 'dumb' ? process.env.TERM : 'xterm-256color';
    if (!env.AGLIT_SUPPRESS_STORAGE_LOGS) {
      env.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    }
    delete env.AGLIT_DISABLE_PTY;
    delete env.CODEX_TUI_MODE;

    if (this.initial && this.initial.trim()) {
      env.CODEX_INITIAL_MESSAGE = this.initial;
    } else {
      delete env.CODEX_INITIAL_MESSAGE;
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
        'You are resuming an ongoing Aglit Codex session.',
        'Use the following conversation transcript to continue seamlessly:',
        '',
        transcript,
        '',
        'Continue the conversation naturally from this context.'
      ].join('\n');
    } catch (error) {
      this.warn(`Failed to build Codex conversation prefill: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing Codex CLI directly without agent configuration');

    await this.checkCodexCli();

    if (typeof this.oneShot === 'string') {
      await this.startCodexCli('default');
    } else if (this.autoStart && !this.oneShot) {
      await this.startCodexCli('default');
    } else if (this.oneShot) {
      console.log('\n⚡ One-shot mode enabled but no prompt provided.');
      console.log('   Supply --one-shot "<prompt>" to execute without launching the interactive CLI.');
    } else {
      console.log('\n💡 Codex CLI is available. To start manually, run: codex');
    }
  }

  private async executeOneShot(
    userCommand: string,
    sessionPath: string,
    sessionId: string,
    agentId: string,
    prefillMessage?: string | null
  ): Promise<void> {
    if (this.dryRun) {
      console.log(`\n🔍 [Dry Run] Would execute: codex "${userCommand}"`);
      return;
    }

    const conversationPrefill = prefillMessage ?? this.buildConversationHistoryPrefill(sessionPath);
    const combinedPrompt = conversationPrefill
      ? `${conversationPrefill}\n\nNew request: ${userCommand}`
      : userCommand;

    await this.logUserMessage(sessionPath, combinedPrompt, agentId);

    const env = this.prepareProviderEnv(agentId, sessionId, sessionPath);
    const handle = await this.startProviderInvocation(
      {
        provider: 'codex',
        agentId,
        sessionId,
        sessionPath,
        prompt: combinedPrompt,
        providerArgs: this.providerArgs,
        workingDirectory: process.cwd(),
        additionalEnv: this.sanitizeEnv(env)
      },
      {
        onStdout: chunk => process.stdout.write(chunk),
        onStderr: chunk => process.stderr.write(chunk)
      }
    );

    await new Promise<void>((resolve) => {
      handle.onExit(async () => {
        await handle.cleanup().catch(error => {
          console.warn('⚠️  Failed to cleanup Codex invocation:', error);
        });
        resolve();
      });
    });
  }


  static async restoreBackup(backupFilename: string): Promise<{ success: boolean; message: string; error?: string }> {
    try {
      const fs = require('fs');
      const path = require('path');
      const os = require('os');

      const backupDir = path.join(os.homedir(), '.aglit-ai', 'backups', 'codex-cli');
      const backupPath = path.join(backupDir, backupFilename);
      const configPath = path.join(os.homedir(), '.config', 'codex', 'config.json');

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
        console.log(`📦 [Codex CLI] Created pre-restore backup at: ${preRestoreBackupPath}`);
      } else {
        console.log('ℹ️ [Codex CLI] No existing config to backup before restore');
      }

      // Restore the backup
      fs.copyFileSync(backupPath, configPath);
      console.log(`✅ [Codex CLI] Restored backup ${backupFilename}`);

      return {
        success: true,
        message: `Backup restored successfully from ${backupFilename}`
      };
    } catch (error) {
      console.error('❌ [Codex CLI] Failed to restore backup:', error);
      return {
        success: false,
        message: 'Failed to restore backup',
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }
}
