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

    try {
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
      'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js';

    this.log(`Adding agent server: ${serverName}`);
    this.log(`Using Node.js: ${nodeExecutable}`);
    this.log(`Using MCP server: ${mcpServerPath}`);

    if (this.additionalArgs.length > 0) {
      this.log(`Additional Codex CLI arguments: ${this.additionalArgs.join(' ')}`);
    }

    const codexCommand = this.getCodexCliPath();
    const baseCommand = `${codexCommand} mcp add ${serverName} "${nodeExecutable}" -- "${mcpServerPath}" --agent-id ${agentId}`;
    const addCommand = this.appendAdditionalArgs(baseCommand);

    await this.runCommand(addCommand, `Adding agent ${agentId} as ${serverName}`);
    this.log(`Successfully added agent server: ${serverName}`);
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
    const serverName = this.generateServerName(agentId);

    // Build the Codex CLI command - since we configured the MCP server with 'codex mcp add',
    // Codex CLI will automatically use it. We can optionally restrict to specific tools.
    const codexCommand = this.getCodexCliPath();
    const baseCommand = codexCommand;
    const command = this.appendAdditionalArgs(baseCommand);

    if (this.verbose) {
      console.log('\n🚀 Starting Codex CLI with configured agent...');
      console.log(`📡 MCP Server: ${serverName}`);
      console.log(`🎯 Agent: ${agentId}`);
      if (this.additionalArgs.length > 0) {
        console.log(`📝 Additional arguments: ${this.additionalArgs.join(' ')}`);
      }
      console.log('🔍 Command to execute:');
      console.log(`   ${command}`);
    } else if (!this.oneShot) {
      // Only log "Starting Codex CLI..." if NOT in one-shot mode
      console.log('Starting Codex CLI…');
    }

    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder(agentId, sessionId);
    const sessionPath = this.getSessionPath(agentId, sessionId);

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Codex CLI with the above configuration');
      console.log('💡 To actually start Codex CLI, run without --dry-run flag');
      return;
    }

    if (this.oneShot) {
      if (typeof this.oneShot === 'string') {
        // Suppress one-shot mode banner - go straight to execution
        await this.executeOneShot(command, this.oneShot, sessionPath, sessionId, agentId);
        return;
      } else {
        console.log('\n⚡ One-shot mode: Codex CLI configured but not started interactively');
        console.log('💡 To start Codex CLI manually when ready, run:');
        console.log(`   ${command}`);
        console.log(`🎯 Your agent "${serverName}" is ready and configured`);
        return;
      }
    }

    if (this.verbose) {
      console.log('\n📋 Starting Codex CLI:');
      console.log('  • Codex CLI will start with your configured agent');
      console.log('  • You can ask "what tools do you have access to" to test the integration');
      console.log('  • Use Ctrl+C to exit Codex CLI when done');
      console.log('  • Your agent tools will be available during the session');
    }

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const codexCliPath = PathManager.getCodexCliPath();

    const env = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
    };

    const codexResumeSessionId = this.sessionId
      ? this.getStoredCodexSessionId(sessionPath, agentId)
      : null;
    if (this.sessionId && !codexResumeSessionId) {
      this.warn(`Codex resume requested for session "${this.sessionId}" but no stored Codex session id was found.`);
    }

    // Use current working directory for CLI execution, session path only for storage
    const workingDirectory = process.cwd();
    // Use 'codex resume <session-id>' when resuming, otherwise use regular 'codex'
    const codexArgs = codexResumeSessionId
      ? ['resume', codexResumeSessionId, ...this.providerArgs]
      : [...this.providerArgs];

    const prefillInitial = Boolean(this.initial);
    if (prefillInitial) {
      console.log('⚡ Prefilling Codex CLI with initial message. Conversation will stay interactive.');
    }
    const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([path.dirname(codexCliPath)]);
    const codexHistoryInitialSize = this.getCodexHistoryInitialSize();
    const { child: codexProcess } = await this.spawnSandboxedProcess(
      nodeExecutable,
      [codexCliPath, ...codexArgs],
      {
        stdio: prefillInitial ? ['pipe', 'inherit', 'inherit'] : 'inherit',
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs
    );

    if (prefillInitial && codexProcess.stdin) {
      const stdinStream = codexProcess.stdin as (NodeJS.WritableStream & {
        destroyed?: boolean;
        setDefaultEncoding?: (encoding: BufferEncoding) => void;
      }) | null;
      if (stdinStream) {
        const initialMessage = this.initial?.endsWith('\n') ? this.initial : `${this.initial}\n`;
        const userInput = process.stdin;

        // Forward subsequent user input directly to Codex CLI
        userInput.resume();
        userInput.setEncoding('utf8');
        userInput.pipe(stdinStream);

        // Seed the interactive session with the provided initial message
        stdinStream.setDefaultEncoding?.('utf8');
        stdinStream.write(initialMessage, 'utf8');

        const cleanup = () => {
          try {
            userInput.unpipe(stdinStream);
          } catch (_) {
            /* no-op */
          }
        };

        codexProcess.on('close', cleanup);
        codexProcess.on('exit', cleanup);
        stdinStream.on('error', cleanup);
      } else {
        console.warn('⚠️ Unable to prefill Codex CLI input; stdin is not available.');
      }
    }

    // Wait for the process to complete
    await new Promise<void>((resolve) => {
      codexProcess.on('close', (code: number, signal: string) => {
        if (this.verbose) {
          console.log(`\n📊 [Codex Process Closed] code: ${code}, signal: ${signal}`);
        }

        this.resolveCodexSessionId(codexHistoryInitialSize, sessionPath, agentId, codexResumeSessionId);

        if (code === 0) {
          if (this.verbose) {
            console.log('\n✅ Codex CLI session ended successfully');
          }
        } else if (code !== null) {
          console.log(`\n⚠️  Codex CLI session ended with code ${code}`);
        }
        process.exit(code || 0);
      });

      codexProcess.on('error', (err: Error) => {
        console.error('\n❌ Codex CLI process error:', err.message);
        process.exit(1);
      });
    });
  }

  private getStoredCodexSessionId(sessionPath: string, agentId?: string): string | null {
    const metadataPath = path.join(sessionPath, 'codex-session.json');

    try {
      if (!fs.existsSync(metadataPath)) {
        return null;
      }

      const raw = fs.readFileSync(metadataPath, 'utf-8');
      if (!raw.trim()) {
        return null;
      }

      const parsed = JSON.parse(raw);
      const storedSessionId = typeof parsed?.codexSessionId === 'string' ? parsed.codexSessionId.trim() : '';
      if (!storedSessionId) {
        return null;
      }

      if (agentId) {
        const recordedAgentId = typeof parsed?.agentId === 'string' ? parsed.agentId.trim() : '';
        if (recordedAgentId && recordedAgentId !== agentId) {
          this.warn(`Codex session metadata belongs to agent "${recordedAgentId}" (expected "${agentId}").`);
          return null;
        }
      }

      return storedSessionId;
    } catch (error) {
      this.warn(`Failed to read Codex session metadata from ${metadataPath}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private getCodexHistoryPath(): string {
    return path.join(os.homedir(), '.codex', 'history.jsonl');
  }

  private getCodexHistoryInitialSize(): number {
    try {
      const historyPath = this.getCodexHistoryPath();
      if (!fs.existsSync(historyPath)) {
        return 0;
      }
      return fs.statSync(historyPath).size;
    } catch (error) {
      this.warn(`Failed to inspect Codex history file: ${error instanceof Error ? error.message : error}`);
      return 0;
    }
  }

  private parseCodexHistorySessionIds(content: string): string[] {
    const trimmed = content.trim();
    if (!trimmed) {
      return [];
    }

    const lines = trimmed.split(/\r?\n/);
    const sessionIds: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        continue;
      }

      try {
        const record = JSON.parse(line);
        if (record && typeof record.session_id === 'string') {
          const candidate = record.session_id.trim();
          if (candidate) {
            sessionIds.push(candidate);
          }
        }
      } catch (error) {
        this.warn(`Failed to parse Codex history line: ${error instanceof Error ? error.message : error}`);
      }
    }

    return sessionIds;
  }

  private getLatestCodexSessionIdFromHistory(initialSize: number): string | null {
    try {
      const historyPath = this.getCodexHistoryPath();
      if (!fs.existsSync(historyPath)) {
        return null;
      }

      const buffer = fs.readFileSync(historyPath);
      if (!buffer.length) {
        return null;
      }

      const appendedContent = buffer.length > initialSize
        ? buffer.slice(initialSize).toString('utf-8')
        : '';

      const appended = this.parseCodexHistorySessionIds(appendedContent);
      if (appended.length > 0) {
        return appended[appended.length - 1];
      }

      const full = this.parseCodexHistorySessionIds(buffer.toString('utf-8'));
      if (full.length > 0) {
        return full[full.length - 1];
      }
    } catch (error) {
      this.warn(`Failed to read Codex history: ${error instanceof Error ? error.message : error}`);
    }

    return null;
  }

  private persistCodexSessionMetadata(sessionPath: string, codexSessionId: string, agentId?: string): void {
    const metadataPath = path.join(sessionPath, 'codex-session.json');
    try {
      const metadata: Record<string, string> = {
        codexSessionId,
        updatedAt: new Date().toISOString()
      };

      if (agentId) {
        metadata.agentId = agentId;
      }

      fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
      console.log('📝 [Codex CLI] Persisted Codex session ID:', codexSessionId);
    } catch (error) {
      this.warn(`Failed to persist Codex session metadata to ${metadataPath}: ${error instanceof Error ? error.message : error}`);
    }
  }

  private resolveCodexSessionId(
    historyInitialSize: number,
    sessionPath: string,
    agentId: string | undefined,
    fallbackSessionId: string | null
  ): string | null {
    const derivedSessionId = this.getLatestCodexSessionIdFromHistory(historyInitialSize);
    const resolvedSessionId = derivedSessionId || fallbackSessionId;

    if (!resolvedSessionId) {
      this.warn('Unable to determine Codex session ID after execution. Resume will create a new session.');
      return null;
    }

    if (fallbackSessionId && derivedSessionId && derivedSessionId !== fallbackSessionId) {
      this.warn(`Codex session ID changed from ${fallbackSessionId} to ${derivedSessionId}. Using latest.`);
    }

    this.persistCodexSessionMetadata(sessionPath, resolvedSessionId, agentId);
    return resolvedSessionId;
  }

  async executeDirectly(): Promise<void> {
    this.log('Executing Codex CLI directly without agent configuration');

    // Step 1: Check if Codex CLI is available
    await this.checkCodexCli();

    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder('default', sessionId);
    const sessionPath = this.getSessionPath('default', sessionId);

    if (typeof this.oneShot === 'string') {
      // Execute one-shot command directly
      console.log('\n⚡ One-shot mode: Executing command with Codex CLI...');
      await this.executeOneShot(this.getCodexCliPath(), this.oneShot, sessionPath, sessionId, 'default');
    } else if (this.autoStart && !this.oneShot) {
      // Start Codex CLI interactively
      await this.startCodexDirectly(sessionPath, sessionId, 'default');
    } else {
      console.log('\n💡 Codex CLI is available. To start manually, run: codex');
    }
  }

  private async executeOneShot(
    _baseCommand: string,
    userCommand: string,
    sessionPath: string,
    sessionId: string,
    agentId?: string
  ): Promise<void> {
    // Suppress all logging in one-shot mode for clean output
    if (this.dryRun) {
      console.log(`\n🔍 [Dry Run] Would execute: codex "${userCommand}"`);
      return;
    }

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const codexCliPath = PathManager.getCodexCliPath();
    const workingDirectory = process.cwd();
    const env = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
    };

    const codexResumeSessionId = this.sessionId
      ? this.getStoredCodexSessionId(sessionPath, agentId)
      : null;
    if (this.sessionId && !codexResumeSessionId) {
      const agentLabel = agentId ? ` for agent "${agentId}"` : '';
      this.warn(`Codex resume requested for session "${this.sessionId}"${agentLabel} but no stored Codex session id was found.`);
    }

    const args = codexResumeSessionId
      ? ['exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-C', workingDirectory, 'resume', codexResumeSessionId, userCommand]
      : ['exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', ...this.providerArgs, userCommand];

    const sandboxWriteDirs = Array.from(new Set([
      ...this.getSandboxWriteDirectories(sessionPath),
      path.join(os.homedir(), '.codex')
    ]));
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([path.dirname(codexCliPath)]);
    const codexHistoryInitialSize = this.getCodexHistoryInitialSize();
    const { child: codexProcess } = await this.spawnSandboxedProcess(
      nodeExecutable,
      [codexCliPath, ...args],
      {
        stdio: ['ignore', 'inherit', 'inherit'],
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs
    );

    await new Promise<void>((resolve) => {
      codexProcess.on('close', () => {
        this.resolveCodexSessionId(codexHistoryInitialSize, sessionPath, agentId, codexResumeSessionId);
        resolve();
      });
      codexProcess.on('error', () => resolve());
    });
  }

  private async startCodexDirectly(sessionPath: string, sessionId: string, agentId: string): Promise<void> {
    const codexCommand = this.getCodexCliPath();
    const baseCommand = codexCommand;
    const command = this.appendAdditionalArgs(baseCommand);

    console.log('\n🚀 Starting Codex CLI directly...');
    if (this.initial) {
      console.log('⚡ Prefilling Codex CLI with initial message. Conversation will stay interactive.');
    }
    console.log('🔍 Command to execute:');
    console.log(`   ${command}`);

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const codexCliPath = PathManager.getCodexCliPath();
    // Use current working directory for CLI execution, session path only for storage
    const workingDirectory = process.cwd();
    const env = {
      ...process.env,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
    };

    const codexResumeSessionId = this.sessionId
      ? this.getStoredCodexSessionId(sessionPath)
      : null;
    if (this.sessionId && !codexResumeSessionId) {
      this.warn(`Codex resume requested for session "${this.sessionId}" but no stored Codex session id was found.`);
    }

    const prefillInitial = Boolean(this.initial);
    const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([path.dirname(codexCliPath)]);
    const codexArgs = codexResumeSessionId
      ? ['resume', codexResumeSessionId, ...this.providerArgs]
      : [...this.providerArgs];

    const codexHistoryInitialSize = this.getCodexHistoryInitialSize();
    const { child: codexProcess } = await this.spawnSandboxedProcess(
      nodeExecutable,
      [codexCliPath, ...codexArgs],
      {
        stdio: prefillInitial ? ['pipe', 'inherit', 'inherit'] : 'inherit',
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs
    );

    if (prefillInitial && codexProcess.stdin) {
      const stdinStream = codexProcess.stdin as (NodeJS.WritableStream & {
        destroyed?: boolean;
        setDefaultEncoding?: (encoding: BufferEncoding) => void;
      }) | null;
      if (stdinStream) {
        const initialMessage = this.initial?.endsWith('\n') ? this.initial : `${this.initial}\n`;
        const userInput = process.stdin;

        userInput.resume();
        userInput.setEncoding('utf8');
        userInput.pipe(stdinStream);

        stdinStream.setDefaultEncoding?.('utf8');
        stdinStream.write(initialMessage, 'utf8');

        const cleanup = () => {
          try {
            userInput.unpipe(stdinStream);
          } catch (_) {
            /* no-op */
          }
        };

        codexProcess.on('close', cleanup);
        codexProcess.on('exit', cleanup);
        stdinStream.on('error', cleanup);
      } else {
        console.warn('⚠️ Unable to prefill Codex CLI input; stdin is not available.');
      }
    }

    // Wait for the process to complete
    await new Promise<void>((resolve) => {
      codexProcess.on('close', (code: number) => {
        this.resolveCodexSessionId(codexHistoryInitialSize, sessionPath, agentId, codexResumeSessionId);
        if (code === 0) {
          console.log('\n✅ Codex CLI session ended successfully');
        } else {
          console.log(`\n⚠️  Codex CLI session ended with code ${code}`);
        }
        process.exit(code || 0);
      });

      codexProcess.on('error', (err: Error) => {
        console.error('\n❌ Codex CLI process error:', err.message);
        process.exit(1);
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
