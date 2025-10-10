import { PathManager } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BaseCommandHandler, type HandlerOptions } from './base-handler';

interface CodexSessionState {
  sessionId: string;
  sessionPath: string;
  codexHome: string;
  codexConfigRoot: string;
  codexConfigPath: string;
}

export class CodexCliHandler extends BaseCommandHandler {
  protected provider = 'codex';
  private activeSession: CodexSessionState | null = null;
  private lastContainerRequirement: { requiresContainer: boolean; runtime: 'podman' | 'docker' | null } | null = null;

  constructor(options: HandlerOptions) {
    super(options);
    if (this.debug) {
      this.providerArgs = this.providerArgs.filter(arg => arg !== '--debug' && arg !== '--debug-to-stderr');
      const env = { ...(this.commandEnv ?? process.env) };
      env.CODEX_LOG_LEVEL = env.CODEX_LOG_LEVEL || 'debug';
      env.CODEX_DEBUG = env.CODEX_DEBUG || '1';
      this.commandEnv = env;
    }
  }

  private getCodexHome(createIfMissing: boolean = false): string {
    const envHome = this.commandEnv?.CODEX_HOME || process.env.CODEX_HOME;
    const resolved = envHome ? path.resolve(envHome) : path.join(os.homedir(), '.codex');
    if (createIfMissing && !fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    return resolved;
  }

  private getCodexConfigPath(createIfMissing: boolean = false): string {
    const codexHome = this.getCodexHome(createIfMissing);
    const configPath = path.join(codexHome, 'config.toml');
    if (createIfMissing && !fs.existsSync(configPath)) {
      fs.writeFileSync(configPath, '', 'utf-8');
    }
    return configPath;
  }

  private copyFileIfExists(source: string, destination: string): void {
    try {
      if (fs.existsSync(source)) {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(source, destination);
      }
    } catch (error) {
      this.warn(`Failed to copy ${source} → ${destination}: ${error instanceof Error ? error.message : error}`);
    }
  }

  private copyDirectoryIfExists(source: string, destination: string): void {
    try {
      if (fs.existsSync(source)) {
        fs.mkdirSync(destination, { recursive: true });
        fs.cpSync(source, destination, { recursive: true });
      }
    } catch (error) {
      this.warn(`Failed to copy directory ${source} → ${destination}: ${error instanceof Error ? error.message : error}`);
    }
  }

  private mapHostPathToContainer(hostPath: string): string | null {
    try {
      const resolvedHost = path.resolve(hostPath);
      const workspaceRoot = PathManager.findWorkspaceRoot?.() ?? null;
      const installationRoot = this.installationInfo?.appInstallationPath
        ? path.resolve(this.installationInfo.appInstallationPath)
        : null;

      const toContainerPath = (basePath: string | null): string | null => {
        if (!basePath) {
          return null;
        }

        const normalizedBase = path.resolve(basePath);
        const relative = path.relative(normalizedBase, resolvedHost);

        if (relative === '' || relative === '.') {
          return '/workspace';
        }

        if (path.isAbsolute(relative)) {
          return null;
        }

        const segments = relative.split(path.sep);
        if (segments.some(segment => segment === '..')) {
          return null;
        }

        const normalized = segments.filter(Boolean).join(path.posix.sep);
        if (!normalized) {
          return '/workspace';
        }

        return `/workspace/${normalized}`;
      };

      return (
        toContainerPath(workspaceRoot) ??
        toContainerPath(installationRoot) ??
        toContainerPath(process.cwd()) ??
        null
      );
    } catch {
      return null;
    }
  }

  private sanitizeCodexConfig(raw: string, serverName?: string): string {
    if (!raw) {
      return '';
    }

    let sanitized = raw.replace(/\r\n/g, '\n').replace(/\\n/g, '\n');

    if (serverName) {
      const escapedName = serverName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const sectionRegex = new RegExp(`\\[mcp_servers\\.${escapedName}\\][\\s\\S]*?(?=\\n\\[|$)`, 'g');
      sanitized = sanitized.replace(sectionRegex, '');
    }

    sanitized = sanitized.replace(/\n?command\s*=\s*".*?"\nargs\s*=\s*\[[^\]]*]\n?/g, '\n');

    // Repair entries that accidentally inserted a standalone "--" argument before the executable
    sanitized = sanitized.replace(/(args\s*=\s*\[\s*)"--"\s*,\s*/g, '$1');

    sanitized = sanitized.replace(/\n?\[mcp_servers\.[^\]]+\][\s\S]*?(?=\n\[|$)/g, (block) => {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) {
        return '\n';
      }
      return trimmedBlock.includes('command =') && trimmedBlock.includes('args =') ? `\n${trimmedBlock}\n` : '\n';
    });

    sanitized = sanitized.replace(/\n{3,}/g, '\n\n');

    return sanitized.trimEnd();
  }

  private prepareSessionCodexState(agentId: string): CodexSessionState {
    if (this.activeSession) {
      return this.activeSession;
    }

    const sessionId = this.sessionId ?? (this.sessionId = this.generateSessionId());
    const sessionPath = this.getSessionPath(agentId, sessionId, true);
    const stateRoot = path.join(sessionPath, '.codex-state');
    const hostHome = os.homedir();
    const hostCodexHome = path.join(hostHome, '.codex');
    const hostCodexConfigDir = path.join(hostHome, '.config', 'codex');
    const hostCodexConfigRoot = path.join(hostHome, '.config');

    const usingContainer = this.containerRequirement?.requiresContainer ?? false;

    let codexHome: string;
    let codexConfigRoot: string;
    let codexConfigDir: string;
    let configPath: string;

    if (usingContainer) {
      codexHome = hostCodexHome;
      codexConfigRoot = hostCodexConfigRoot;
      codexConfigDir = hostCodexConfigDir;
      fs.mkdirSync(codexHome, { recursive: true });
      fs.mkdirSync(codexConfigDir, { recursive: true });
      configPath = path.join(codexHome, 'config.toml');
      const hostBridgeEntry = this.installationInfo.mcpBridgeEntryPath;
      const hostStandalone = this.installationInfo.mcpStandalonePath;
      const containerBridgeEntry = hostBridgeEntry ? this.mapHostPathToContainer(hostBridgeEntry) : null;
      const containerStandalone = hostStandalone ? this.mapHostPathToContainer(hostStandalone) : null;

      if (hostBridgeEntry && hostStandalone && containerBridgeEntry && containerStandalone) {
        if (this.debug) {
          this.log(`[CodexPath] host bridge: ${hostBridgeEntry}`);
          this.log(`[CodexPath] container bridge: ${containerBridgeEntry}`);
          this.log(`[CodexPath] host standalone: ${hostStandalone}`);
          this.log(`[CodexPath] container standalone: ${containerStandalone}`);
        }
        const updatedEnv: Record<string, string> = {
          ...(this.commandEnv ? Object.fromEntries(Object.entries(this.commandEnv).filter(([, value]) => typeof value === 'string')) : {}),
          AGLIT_MCP_SERVER_HOST_PATH: hostBridgeEntry,
          AGLIT_MCP_SERVER_CONTAINER_PATH: containerBridgeEntry,
          AGLIT_MCP_ORIGINAL_HOST_PATH: hostStandalone,
          AGLIT_MCP_ORIGINAL_CONTAINER_PATH: containerStandalone,
          AGLIT_MCP_BRIDGE_ENTRY_PATH: hostBridgeEntry,
          AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH: containerBridgeEntry,
          AGLIT_MCP_ORIGINAL_PATH: hostStandalone
        };

        this.commandEnv = {
          ...process.env,
          ...updatedEnv
        };

        Object.assign(process.env, updatedEnv);
      } else {
        this.warn('Failed to resolve MCP bridge paths for container execution; falling back to host paths.');
      }
    } else {
      const sessionCodexHome = path.join(stateRoot, '.codex');
      const sessionCodexConfigRoot = path.join(stateRoot, '.config');
      const sessionCodexConfigDir = path.join(sessionCodexConfigRoot, 'codex');

      fs.mkdirSync(sessionCodexHome, { recursive: true });
      fs.mkdirSync(sessionCodexConfigDir, { recursive: true });

      this.copyDirectoryIfExists(hostCodexHome, sessionCodexHome);
      this.copyDirectoryIfExists(hostCodexConfigDir, sessionCodexConfigDir);

      codexHome = sessionCodexHome;
      codexConfigRoot = sessionCodexConfigRoot;
      codexConfigDir = sessionCodexConfigDir;
      configPath = path.join(codexHome, 'config.toml');
    }

    const serverName = this.generateServerName(agentId);
    const hostConfigPath = path.join(hostCodexHome, 'config.toml');
    const hostConfig = fs.existsSync(hostConfigPath) ? fs.readFileSync(hostConfigPath, 'utf-8') : '';
    const sanitizedConfig = this.sanitizeCodexConfig(hostConfig, serverName);
    const normalizedConfig = sanitizedConfig ? `${sanitizedConfig}\n` : '';

    // Only write to config paths when NOT using containers
    // Containers get their config written via writeCodexConfigToContainer in provider-invocation-service
    if (!usingContainer) {
      fs.writeFileSync(configPath, normalizedConfig, 'utf-8');
      const configDirPath = path.join(codexConfigDir, 'config.toml');
      fs.writeFileSync(configDirPath, normalizedConfig, 'utf-8');
    }

    this.activeSession = {
      sessionId,
      sessionPath,
      codexHome,
      codexConfigRoot,
      codexConfigPath: configPath
    };

    if (!usingContainer) {
      const env = { ...(this.commandEnv ?? process.env) };
      env.CODEX_HOME = codexHome;
      env.XDG_CONFIG_HOME = codexConfigRoot;
      env.CODEX_CONFIG_DIR = path.join(codexConfigRoot, 'codex');
      this.commandEnv = env;
    }

    return this.activeSession;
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
    const containerRequirement = await this.prepareContainerExecution(agentId);
    this.lastContainerRequirement = containerRequirement;
    const usingContainer = containerRequirement.requiresContainer;
    this.prepareSessionCodexState(agentId);

    // Step 2: Remove all existing MCP servers (more robust than just aglit- prefixed)
    await this.removeExistingServers(agentId);

    // Step 3: Add this agent with bundled Node.js
    // Skip adding to host Codex config when using containers
    // Container configs are managed by writeCodexConfigToContainer in provider-invocation-service
    if (!usingContainer) {
      await this.addAgentServer(agentId);
    } else if (this.verbose) {
      this.log(`Skipping Codex MCP server registration (using container)`);
    }

    // Step 4: Verify configuration
    // Skip verification when using containers since host Codex won't have the server
    if (!usingContainer) {
      await this.verifyConfiguration(agentId);
    }

    // Step 5: Start Codex CLI with the configured agent (if auto-start is enabled)
    if (this.autoStart) {
      await this.startCodexCli(agentId, usingContainer);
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

  private async removeExistingServers(agentId: string): Promise<void> {
    // Skip removing servers from host Codex config when using containers
    // Container configs are managed separately by provider-invocation-service
    const usingContainer = this.containerRequirement?.requiresContainer ?? false;
    if (usingContainer) {
      if (this.verbose) {
        this.log(`Skipping host Codex server removal (using container)`);
      }
      return;
    }

    const serverName = this.generateServerName(agentId);
    const configPath = this.getCodexConfigPath(true);
    const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf-8') : '';
    const sanitized = this.sanitizeCodexConfig(existing, serverName);
    fs.writeFileSync(configPath, sanitized ? `${sanitized}\n` : '', 'utf-8');

    const codexCommand = this.getCodexCliPath();
    try {
      await this.runCommand(`${codexCommand} mcp remove "${serverName}"`, `Removing existing MCP server ${serverName}`);
    } catch (error: any) {
      if (this.verbose) {
        this.log(`No existing Codex MCP server named ${serverName} to remove (${error?.message ?? 'none'})`);
      }
    }
  }

  private async addAgentServer(agentId: string): Promise<void> {
    const serverName = this.generateServerName(agentId);
    const nodeExecutable = this.installationInfo.nodeExecutablePath || 'node';
    const envSource = this.commandEnv ?? process.env;
    const hostOverride = envSource?.AGLIT_MCP_SERVER_HOST_PATH || process.env.AGLIT_MCP_SERVER_HOST_PATH;
    const containerOverride = envSource?.AGLIT_MCP_SERVER_CONTAINER_PATH || process.env.AGLIT_MCP_SERVER_CONTAINER_PATH;
    const mcpServerPath = hostOverride ||
      this.installationInfo.mcpStandalonePath ||
      this.installationInfo.mcpStandaloneRelativePath ||
      'packages/desktop-app/api/dist/standalone/mcp-stdio-server.js';

    this.log(`Adding agent server: ${serverName}`);
    this.log(`Using Node.js: ${nodeExecutable}`);
    this.log(`Using MCP server: ${mcpServerPath}`);
    if (hostOverride && containerOverride && this.verbose) {
      this.log(`Container MCP server path: ${containerOverride}`);
    }

    if (this.additionalArgs.length > 0) {
      this.log(`Additional Codex CLI arguments: ${this.additionalArgs.join(' ')}`);
    }

    const codexCommand = this.getCodexCliPath();
    const baseCommand = `${codexCommand} mcp add ${serverName} "${nodeExecutable}" -- "${mcpServerPath}" --agent-id ${agentId}`;
    const addCommand = this.appendAdditionalArgs(baseCommand, false);

    await this.runCommand(addCommand, `Adding agent ${agentId} as ${serverName}`);
    this.ensureCodexConfigSync({
      serverName,
      agentId,
      nodeExecutable,
      mcpServerPath,
      containerOverride: containerOverride || undefined
    });
    this.log(`Successfully added agent server: ${serverName}`);
  }

  private ensureCodexConfigSync(params: {
    serverName: string;
    agentId: string;
    nodeExecutable: string;
    mcpServerPath: string;
    containerOverride?: string;
  }): void {
    const { serverName, agentId, nodeExecutable, mcpServerPath, containerOverride } = params;

    // Skip writing to host config when using containers
    // Container configs are managed by writeCodexConfigToContainer in provider-invocation-service
    const usingContainer = this.containerRequirement?.requiresContainer ?? false;
    if (usingContainer) {
      if (this.verbose) {
        this.log(`Skipping host Codex config sync (using container)`);
      }
      return;
    }

    try {
      const configPath = this.getCodexConfigPath(true);
      const resolvedServerPath = path.isAbsolute(mcpServerPath)
        ? mcpServerPath
        : path.resolve(mcpServerPath);
      const workspaceContainerPath = this.mapHostPathToContainer(resolvedServerPath);

      const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf-8') : '';
      const cleaned = this.sanitizeCodexConfig(existing, serverName);

      const sessionId = this.activeSession?.sessionId ?? this.sessionId ?? '';
      const escapedNode = 'node';
      const envSource = this.commandEnv ?? process.env;
      const containerPathOverride = containerOverride ||
        envSource?.AGLIT_MCP_SERVER_CONTAINER_PATH ||
        process.env.AGLIT_MCP_SERVER_CONTAINER_PATH;

      let targetServerPath = resolvedServerPath;
      if (containerPathOverride && containerPathOverride.trim().length > 0) {
        targetServerPath = containerPathOverride.trim();
      } else if (workspaceContainerPath) {
        targetServerPath = workspaceContainerPath;
      } else {
        const cwd = process.cwd();
        const relativeFromCwd = path.relative(cwd, resolvedServerPath);
        if (relativeFromCwd && !relativeFromCwd.startsWith('..')) {
          const normalizedRelative = relativeFromCwd.split(path.sep).join(path.posix.sep);
          targetServerPath = path.posix.join('/workspace', normalizedRelative);
        }
      }
      const escapedServer = targetServerPath.replace(/\\/g, '\\\\');
      const canonicalSection =
        `[mcp_servers.${serverName}]\n` +
        `command = "${escapedNode}"\n` +
        `args = ["${escapedServer}", "--agent-id", "${agentId}", "--session-id", "${sessionId}"]\n`;

      const projectPaths = new Set<string>();
      if (this.activeSession?.sessionPath) {
        projectPaths.add(this.activeSession.sessionPath);
        if (this.containerRequirement?.requiresContainer) {
          const sessionPath = this.activeSession.sessionPath;
          const hostUserData = path.join(os.homedir(), '.aglit-ai');
          if (sessionPath.startsWith(hostUserData)) {
            const relativeSession = path.relative(hostUserData, sessionPath).split(path.sep).join(path.posix.sep);
            projectPaths.add(`/root/.aglit-ai/${relativeSession}`);
          }
        }
      }
      projectPaths.add('/workspace');

      let updatedConfig = cleaned;
      for (const projectPath of projectPaths) {
        const escapedProject = projectPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const projectRegex = new RegExp(
          `\\n?\\[projects\\."${escapedProject}"\\][\\s\\S]*?(?=\\n\\[|$)`,
          'g'
        );
        updatedConfig = updatedConfig.replace(projectRegex, '\n');
      }

      const projectSections = Array.from(projectPaths).map(projectPath => {
        const escapedProject = projectPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        return `[projects."${escapedProject}"]\ntrust_level = "trusted"\n`;
      }).join('\n');

      const trimmed = updatedConfig.trimEnd();
      const separator = trimmed.length === 0 ? '' : (trimmed.endsWith('\n\n') ? '' : '\n\n');
      const combinedSections = `${canonicalSection}\n${projectSections.trimEnd()}\n`;
      const updated = `${trimmed}${separator}${combinedSections}`.replace(/^\n+/, '');

      fs.writeFileSync(configPath, updated.endsWith('\n') ? updated : `${updated}\n`, 'utf-8');
      if (this.activeSession) {
        const configDirPath = path.join(this.activeSession.codexConfigRoot, 'codex', 'config.toml');
        fs.mkdirSync(path.dirname(configDirPath), { recursive: true });
        fs.writeFileSync(configDirPath, updated.endsWith('\n') ? updated : `${updated}\n`, 'utf-8');
      }
      if (this.verbose) {
        this.log(`Synced Codex MCP configuration for ${serverName}`);
      }
    } catch (error) {
      this.warn(`Failed to sync Codex MCP configuration: ${error instanceof Error ? error.message : error}`);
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

  private async startCodexCli(agentId: string, usingContainer?: boolean): Promise<void> {
    const containerMode = typeof usingContainer === 'boolean'
      ? usingContainer
      : this.lastContainerRequirement?.requiresContainer ?? false;
    const sessionState = this.prepareSessionCodexState(agentId);
    const sessionId = sessionState.sessionId;
    await this.initializeSessionFolder(agentId, sessionId);
    const sessionPath = sessionState.sessionPath;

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
        await this.executeOneShot(this.oneShot, sessionPath, sessionId, agentId, containerMode, conversationPrefill);
      } else {
        console.log('\n⚡ One-shot mode enabled but no prompt provided.');
        console.log('   Supply --one-shot "<prompt>" to execute without launching the interactive CLI.');
      }
      return;
    }

    const env = this.prepareProviderEnv(agentId, sessionId, sessionPath, containerMode);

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

  private prepareProviderEnv(agentId: string, sessionId: string, sessionPath: string, usingContainer: boolean): Record<string, string> {
    const sourceEnv = this.commandEnv ?? process.env;
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(sourceEnv)) {
      if (typeof value === 'string') {
        env[key] = value;
      }
    }

    if (env.AGLIT_MCP_SERVER_HOST_PATH) {
      env.AGLIT_MCP_BRIDGE_ENTRY_PATH = env.AGLIT_MCP_SERVER_HOST_PATH;
    }
    if (env.AGLIT_MCP_ORIGINAL_HOST_PATH) {
      env.AGLIT_MCP_ORIGINAL_PATH = env.AGLIT_MCP_ORIGINAL_HOST_PATH;
    }

    if (usingContainer) {
      const containerBridgeEntry = env.AGLIT_MCP_SERVER_CONTAINER_PATH || env.AGLIT_MCP_BRIDGE_ENTRY_CONTAINER_PATH;
      if (containerBridgeEntry) {
        env.AGLIT_MCP_BRIDGE_ENTRY_PATH = containerBridgeEntry;
      }
      if (env.AGLIT_MCP_ORIGINAL_CONTAINER_PATH) {
        env.AGLIT_MCP_ORIGINAL_PATH = env.AGLIT_MCP_ORIGINAL_CONTAINER_PATH;
      }
    }

    if (this.debug) {
      this.log(`[CodexEnv] host bridge entry: ${env.AGLIT_MCP_SERVER_HOST_PATH ?? 'unset'}`);
      this.log(`[CodexEnv] container bridge entry: ${env.AGLIT_MCP_SERVER_CONTAINER_PATH ?? 'unset'}`);
      this.log(`[CodexEnv] effective bridge entry: ${env.AGLIT_MCP_BRIDGE_ENTRY_PATH ?? 'unset'}`);
      this.log(`[CodexEnv] effective original path: ${env.AGLIT_MCP_ORIGINAL_PATH ?? 'unset'}`);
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

    if (usingContainer) {
      env.CODEX_HOME = '/root/.codex';
      env.XDG_CONFIG_HOME = '/root/.config';
      env.CODEX_CONFIG_DIR = '/root/.config/codex';
    } else if (this.activeSession) {
      env.CODEX_HOME ??= this.activeSession.codexHome;
      env.XDG_CONFIG_HOME ??= this.activeSession.codexConfigRoot;
      const inferredConfigDir = path.join(this.activeSession.codexConfigRoot, 'codex');
      env.CODEX_CONFIG_DIR ??= inferredConfigDir;
    }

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
    usingContainer: boolean,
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

    const env = this.prepareProviderEnv(agentId, sessionId, sessionPath, usingContainer);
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
