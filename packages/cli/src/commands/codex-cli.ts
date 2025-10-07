import { spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { URL, fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { PathManager } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { BaseCommandHandler } from './base-handler';

export class CodexCliHandler extends BaseCommandHandler {
  protected provider = 'codex';
  private containerRequirementCache: Map<string, boolean> = new Map();

  private async shouldUseContainer(agentId?: string | null): Promise<boolean> {
    if (!agentId) {
      return false;
    }

    if (this.containerRequirementCache.has(agentId)) {
      return this.containerRequirementCache.get(agentId)!;
    }

    const requiresContainer = await this.requiresContainer(agentId);
    this.containerRequirementCache.set(agentId, requiresContainer);
    return requiresContainer;
  }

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
                  || commandPath.includes('enterprise-desktop')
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
      'node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js';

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

    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);
    const messageParts = [conversationPrefill, this.initial]
      .filter((value): value is string => Boolean(value && value.trim()));
    const prefillMessage = messageParts.length > 0 ? messageParts.join('\n\n---\n\n') : null;

    if (this.dryRun) {
      console.log('\n🔍 [Dry Run] Would start Codex CLI with the above configuration');
      console.log('💡 To actually start Codex CLI, run without --dry-run flag');
      return;
    }

    if (this.oneShot) {
      if (typeof this.oneShot === 'string') {
        // Suppress one-shot mode banner - go straight to execution
        await this.executeOneShot(command, this.oneShot, sessionPath, sessionId, agentId, prefillMessage);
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

    const env = this.getCommandEnvironment({
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_MCP_USE_LOCAL_SERVICES: '1',
    });

    // Use current working directory for CLI execution, session path only for storage
    const workingDirectory = process.cwd();
    const codexArgs = [...this.providerArgs];

    const shouldPrefill = Boolean(prefillMessage);
    if (shouldPrefill) {
      console.log('⚡ Prefilling Codex CLI with initial message. Conversation will stay interactive.');
    }
    const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([path.dirname(codexCliPath)]);
    const { child: codexProcess, cleanup: cleanupSandbox } = await this.launchCodexProcess(
      agentId,
      nodeExecutable,
      [codexCliPath, ...codexArgs],
      {
        stdio: shouldPrefill ? ['pipe', 'inherit', 'inherit'] : 'inherit',
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs,
      sessionPath,
      sessionId
    );

    if (shouldPrefill && codexProcess.stdin && prefillMessage) {
      const stdinStream = codexProcess.stdin as (NodeJS.WritableStream & {
        destroyed?: boolean;
        setDefaultEncoding?: (encoding: BufferEncoding) => void;
      }) | null;
      if (stdinStream) {
        const initialMessage = prefillMessage.endsWith('\n') ? prefillMessage : `${prefillMessage}\n`;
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
        cleanupSandbox().catch((error) => {
          console.warn('⚠️  Failed to cleanup Codex sandbox:', error);
        });

        if (this.verbose) {
          console.log(`\n📊 [Codex Process Closed] code: ${code}, signal: ${signal}`);
        }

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
        cleanupSandbox().finally(() => {
          process.exit(1);
        });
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

    // Step 1: Check if Codex CLI is available
    await this.checkCodexCli();

    const sessionId = this.generateSessionId();
    await this.initializeSessionFolder('default', sessionId);
    const sessionPath = this.getSessionPath('default', sessionId);

    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);
    const messageParts = [conversationPrefill, this.initial]
      .filter((value): value is string => Boolean(value && value.trim()));
    const prefillMessage = messageParts.length > 0 ? messageParts.join('\n\n---\n\n') : null;

    if (typeof this.oneShot === 'string') {
      // Execute one-shot command directly
      console.error('\n⚡ One-shot mode: Executing command with Codex CLI...');
      await this.executeOneShot(this.getCodexCliPath(), this.oneShot, sessionPath, sessionId, 'default', prefillMessage);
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
    agentId?: string,
    prefillMessage?: string | null
  ): Promise<void> {
    if (this.dryRun) {
      console.log(`\n🔍 [Dry Run] Would execute: codex "${userCommand}"`);
      return;
    }

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const codexCliPath = PathManager.getCodexCliPath();
    const workingDirectory = process.cwd();
    const env = this.getCommandEnvironment({
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_MCP_USE_LOCAL_SERVICES: '1',
    });

    const conversationPrefill = prefillMessage ?? this.buildConversationHistoryPrefill(sessionPath);
    const combinedPrompt = conversationPrefill
      ? `${conversationPrefill}\n\nNew request: ${userCommand}`
      : userCommand;

    const args = [
      'exec',
      '--skip-git-repo-check',
      '--dangerously-bypass-approvals-and-sandbox',
      ...this.providerArgs,
      combinedPrompt
    ];

    const sandboxWriteDirs = Array.from(new Set([
      ...this.getSandboxWriteDirectories(sessionPath),
      path.join(os.homedir(), '.codex')
    ]));
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([path.dirname(codexCliPath)]);
    const containerAgentId = agentId && agentId !== 'default' ? agentId : null;
    const { child: codexProcess, cleanup: cleanupSandbox } = await this.launchCodexProcess(
      containerAgentId,
      nodeExecutable,
      [codexCliPath, ...args],
      {
        stdio: ['ignore', 'inherit', 'inherit'],
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs,
      sessionPath,
      sessionId
    );

    await new Promise<void>((resolve) => {
      const complete = () => {
        cleanupSandbox().catch((error) => {
          console.warn('⚠️  Failed to cleanup Codex sandbox:', error);
        }).finally(() => resolve());
      };

      codexProcess.on('close', complete);
      codexProcess.on('error', complete);
    });
  }

  private async startCodexDirectly(sessionPath: string, sessionId: string, agentId: string): Promise<void> {
    const conversationPrefill = this.buildConversationHistoryPrefill(sessionPath);
    const messageParts = [conversationPrefill, this.initial]
      .filter((value): value is string => Boolean(value && value.trim()));
    const prefillMessage = messageParts.length > 0 ? messageParts.join('\n\n---\n\n') : null;

    console.log('\n🚀 Starting Codex CLI directly...');
    if (prefillMessage) {
      console.log('⚡ Prefilling Codex CLI with conversation history.');
    }
    const commandPreview = ['codex', ...this.providerArgs].join(' ');
    console.log('🔍 Command to execute:');
    console.log(`   ${commandPreview}`);

    const nodeExecutable = PathManager.getNodeExecutablePath();
    const codexCliPath = PathManager.getCodexCliPath();
    const workingDirectory = process.cwd();
    const env = this.getCommandEnvironment({
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_AI_PATH: this.installationInfo.appInstallationPath,
      AGLIT_SESSION_ID: sessionId,
      AGLIT_MCP_USE_LOCAL_SERVICES: '1',
    });

    const sandboxWriteDirs = this.getSandboxWriteDirectories(sessionPath);
    const sandboxReadDirs = this.getSandboxReadOnlyDirectories([path.dirname(codexCliPath)]);
    const { child: codexProcess, cleanup: cleanupSandbox } = await this.launchCodexProcess(
      null,
      nodeExecutable,
      [codexCliPath, ...this.providerArgs],
      {
        stdio: prefillMessage ? ['pipe', 'inherit', 'inherit'] : 'inherit',
        cwd: workingDirectory,
        env
      },
      sandboxWriteDirs,
      sandboxReadDirs,
      sessionPath,
      sessionId
    );

    if (prefillMessage && codexProcess.stdin) {
      const stdinStream = codexProcess.stdin as (NodeJS.WritableStream & {
        destroyed?: boolean;
        setDefaultEncoding?: (encoding: BufferEncoding) => void;
      }) | null;
      if (stdinStream) {
        const initialMessage = prefillMessage.endsWith('\n') ? prefillMessage : `${prefillMessage}\n`;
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

    await new Promise<void>((resolve) => {
      codexProcess.on('close', (code: number) => {
        cleanupSandbox().catch((error) => {
          console.warn('⚠️  Failed to cleanup Codex sandbox:', error);
        });

        if (code === 0) {
          console.log('\n✅ Codex CLI session ended successfully');
        } else {
          console.log(`\n⚠️  Codex CLI session ended with code ${code}`);
        }
        process.exit(code || 0);
      });

      codexProcess.on('error', (err: Error) => {
        console.error('\n❌ Codex CLI process error:', err.message);
        cleanupSandbox().finally(() => {
          process.exit(1);
        });
      });
    });
  }

  private async launchCodexProcess(
    agentId: string | null,
    executable: string,
    args: string[],
    spawnOptions: SpawnOptions,
    writeDirs: string[],
    readOnlyDirs: string[],
    sessionPath: string,
    sessionId: string
  ): Promise<{ child: ChildProcess; cleanup: () => Promise<void> }> {
    const useContainer = await this.shouldUseContainer(agentId);

    if (!useContainer) {
      return this.spawnSandboxedProcess(
        executable,
        args,
        spawnOptions,
        writeDirs,
        readOnlyDirs
      );
    }

    return this.spawnCodexInContainer({
      args,
      spawnOptions,
      sessionPath,
      sessionId,
      writeDirs,
      readOnlyDirs,
    });
  }

  private async spawnCodexInContainer(params: {
    args: string[];
    spawnOptions: SpawnOptions;
    sessionPath: string;
    sessionId: string;
    writeDirs: string[];
    readOnlyDirs: string[];
  }): Promise<{ child: ChildProcess; cleanup: () => Promise<void> }> {
    const {
      args,
      spawnOptions,
      sessionPath,
      sessionId,
      writeDirs,
      readOnlyDirs,
    } = params;

    if (args.length === 0) {
      throw new Error('Codex CLI path not provided');
    }

    const cwdOption = spawnOptions.cwd;
    let workspacePath: string;
    if (typeof cwdOption === 'string') {
      workspacePath = path.resolve(cwdOption);
    } else if (cwdOption instanceof URL) {
      workspacePath = path.resolve(fileURLToPath(cwdOption));
    } else {
      workspacePath = process.cwd();
    }
    const normalizedSessionPath = path.resolve(sessionPath);
    const codexCliPath = path.resolve(args[0]);
    const codexArgs = args.slice(1);

    const containerImage = process.env.AGLIT_CLI_CONTAINER_IMAGE || 'docker.io/library/node:20-bullseye';
    const containerName = this.buildContainerName(sessionId);

    const volumeArgs: string[] = [];
    const volumeSet = new Set<string>();

    const addVolume = (source: string | undefined | null, target: string, mode: 'ro' | 'rw' = 'rw') => {
      if (!source) {
        return;
      }
      const resolvedSource = path.resolve(source);
      if (!fs.existsSync(resolvedSource)) {
        return;
      }
      const key = `${resolvedSource}->${target}`;
      if (volumeSet.has(key)) {
        return;
      }
      const suffix = mode === 'ro' ? ':ro' : ':rw';
      volumeArgs.push('-v', `${resolvedSource}:${target}${suffix}`);
      volumeSet.add(key);
    };

    addVolume(normalizedSessionPath, '/session', 'rw');
    addVolume(normalizedSessionPath, normalizedSessionPath, 'rw');
    addVolume(workspacePath, '/session/workspace', 'rw');
    addVolume(workspacePath, workspacePath, 'rw');

    const appPath = path.resolve(this.installationInfo.appInstallationPath);
    addVolume(appPath, appPath, 'ro');

    const nodeExecutablePath = PathManager.getNodeExecutablePath();
    addVolume(path.dirname(nodeExecutablePath), path.dirname(nodeExecutablePath), 'ro');

    const codexPackageDir = path.resolve(codexCliPath, '..', '..');
    addVolume(codexPackageDir, codexPackageDir, 'ro');
    addVolume(codexPackageDir, '/opt/codex', 'ro');

    const mcpStandalonePath = this.installationInfo.mcpStandalonePath;
    if (mcpStandalonePath) {
      addVolume(path.dirname(path.resolve(mcpStandalonePath)), path.dirname(path.resolve(mcpStandalonePath)), 'ro');
    }

    const homeDir = os.homedir();
    addVolume(path.join(homeDir, '.config', 'codex'), path.join(homeDir, '.config', 'codex'), 'rw');
    addVolume(path.join(homeDir, '.claude.json'), path.join(homeDir, '.claude.json'), 'rw');
    addVolume(path.join(homeDir, '.anthropic'), path.join(homeDir, '.anthropic'), 'rw');
    addVolume(path.join(homeDir, '.aglit-ai'), path.join(homeDir, '.aglit-ai'), 'rw');

    for (const writeDir of writeDirs) {
      addVolume(writeDir, writeDir, 'rw');
    }

    for (const readOnlyDir of readOnlyDirs) {
      addVolume(readOnlyDir, readOnlyDir, 'ro');
    }

    const containerEnv = new Map<string, string>();
    containerEnv.set('AGLIT_SESSION_PATH', normalizedSessionPath);
    containerEnv.set('AGLIT_SESSION_PATH_OVERRIDE', normalizedSessionPath);
    containerEnv.set('AGLIT_SESSION_ID', sessionId);
    containerEnv.set('AGLIT_AI_PATH', appPath);
    containerEnv.set('AGLIT_MCP_USE_LOCAL_SERVICES', '1');
    containerEnv.set('HOME', homeDir);
    containerEnv.set('PWD', '/session/workspace');
    containerEnv.set('NODE_NO_READLINE', '1');
    containerEnv.set('PYTHONUNBUFFERED', '1');
    containerEnv.set('AGLIT_CONTAINER_RUNTIME', 'podman');

    const defaultPath = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    containerEnv.set('PATH', `${defaultPath}:${this.toPosixPath(path.join(codexPackageDir, 'node_modules/.bin'))}`);

    if (spawnOptions.env) {
      for (const [key, value] of Object.entries(spawnOptions.env)) {
        if (typeof value === 'string' && value !== undefined && value !== null && !containerEnv.has(key)) {
          containerEnv.set(key, value);
        }
      }
    }

    containerEnv.set('AGLIT_SESSION_PATH', '/session');
    containerEnv.set('AGLIT_SESSION_PATH_OVERRIDE', '/session');
    containerEnv.set('AGLIT_SESSION_ID', sessionId);

    const podmanArgs: string[] = ['run', '--rm', '--name', containerName, '-i'];

    if (process.env.AGLIT_CLI_PODMAN_LOG_LEVEL) {
      podmanArgs.push('--log-level', process.env.AGLIT_CLI_PODMAN_LOG_LEVEL);
    }

    podmanArgs.push(...volumeArgs);

    for (const [key, value] of containerEnv.entries()) {
      podmanArgs.push('-e', `${key}=${value}`);
    }

    const workingDirectoryInContainer = fs.existsSync(workspacePath) ? '/session/workspace' : '/session';
    podmanArgs.push('-w', workingDirectoryInContainer);
    podmanArgs.push(containerImage);

    const codexExecutable = '/opt/codex/bin/' + path.basename(codexCliPath);
    const escapedArgs = codexArgs.map((arg) => this.escapeShellArg(arg)).join(' ');
    const nodeCommand = `node ${this.escapeShellArg(codexExecutable)}${escapedArgs ? ` ${escapedArgs}` : ''}`;
    const shellCommands = [
      'set -e',
      'if [ -d /session/workspace ]; then cd /session/workspace; else cd /session; fi',
      nodeCommand
    ];
    podmanArgs.push('/bin/sh', '-lc', shellCommands.join(' && '));

    if (this.verbose) {
      console.error(`🫙 Launching Codex CLI in Podman container (${containerImage})`);
    }

    const child = spawn('podman', podmanArgs, {
      cwd: spawnOptions.cwd,
      stdio: spawnOptions.stdio ?? 'inherit',
      env: process.env,
    });

    const cleanup = async () => {
      await this.forceRemoveContainer(containerName);
    };

    child.on('error', async (error) => {
      console.error('❌ Failed to start Codex CLI container:', error);
      await cleanup();
    });

    return { child, cleanup };
  }

  private async forceRemoveContainer(containerName: string): Promise<void> {
    return new Promise<void>((resolve) => {
      const remover = spawn('podman', ['rm', '-f', containerName], { stdio: 'ignore' });
      const complete = () => resolve();
      remover.on('error', complete);
      remover.on('close', complete);
    });
  }

  private buildContainerName(sessionId: string): string {
    const sanitizedSessionId = sessionId.replace(/[^a-zA-Z0-9_.-]/g, '-');
    return `codex-${sanitizedSessionId}-${randomUUID().slice(0, 8)}`;
  }

  private escapeShellArg(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  private toPosixPath(target: string): string {
    return target.replace(/\\/g, '/');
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
