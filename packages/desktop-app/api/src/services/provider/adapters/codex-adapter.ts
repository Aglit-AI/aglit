import { execSync, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '@aglit-ai/types';
import {
  CONTAINER_CODEX_CONFIG_DIR,
  CONTAINER_CODEX_HOME_DIR,
  CONTAINER_CODEX_USER,
  CONTAINER_CODEX_USER_HOME_DIR,
} from '../../core/container-paths';
import type {
  ProviderAdapter,
  SanitizedArgs,
  CommandSpec,
  ConfigParams,
  HostConfigParams,
  ContainerConfigParams,
  EnvironmentContext,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';
import type { ProviderIdentifier } from '../provider-invocation-service';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

const CODEX_OWNER = `${CONTAINER_CODEX_USER}:${CONTAINER_CODEX_USER}`;

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\''`)}'`;

function runCodexRootScript(
  runtime: 'podman' | 'docker',
  containerId: string,
  script: string,
  input?: string | Buffer
): void {
  execFileSync(runtime, ['exec', '--user', '0:0', containerId, '/bin/sh', '-lc', script], {
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function writeSecureCodexFile(
  runtime: 'podman' | 'docker',
  containerId: string,
  targetPath: string,
  content: string | Buffer,
  mode: string = '600'
): void {
  const dir = path.posix.dirname(targetPath);
  const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const base64Content = Buffer.from(`${buffer.toString('base64')}\n`, 'utf8');

  const prepareDirScript = [
    'set -e',
    'umask 077',
    `mkdir -p ${shellQuote(dir)}`,
    `chown ${CODEX_OWNER} ${shellQuote(dir)} || true`,
    `chmod 700 ${shellQuote(dir)} || true`,
  ].join(' && ');

  runCodexRootScript(runtime, containerId, prepareDirScript);

  const writeCmd = `${runtime} exec -i ${containerId} sh -c 'umask 077; base64 -d > ${shellQuote(
    `${targetPath}.tmp`
  )}'`;
  execSync(writeCmd, {
    input: base64Content,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const finalizeScript = [
    `chown ${CODEX_OWNER} ${shellQuote(`${targetPath}.tmp`)} || true`,
    `chmod ${mode} ${shellQuote(`${targetPath}.tmp`)}`,
    `mv ${shellQuote(`${targetPath}.tmp`)} ${shellQuote(targetPath)}`,
  ].join(' && ');
  runCodexRootScript(runtime, containerId, finalizeScript);
}

function secureCodexDirectory(
  runtime: 'podman' | 'docker',
  containerId: string,
  directory: string
): void {
  const quotedDir = shellQuote(directory);
  const script = `if [ -d ${quotedDir} ]; then chown -R ${CODEX_OWNER} ${quotedDir} || true; find ${quotedDir} -type d -exec chmod 700 {} +; find ${quotedDir} -type f -exec chmod 600 {} +; fi`;
  runCodexRootScript(runtime, containerId, script);
}

/**
 * Codex CLI adapter
 * Handles all Codex-specific configuration, commands, and environment setup
 */
export class CodexAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'codex';
  private readonly cliPath = PathManager.getCodexCliPath();
  private readonly containerPreparationState = new Map<
    string,
    {
      credentialsCopied: boolean;
      bridgeEntryCopied: boolean;
      lastSessionId?: string;
      lastBridgeEnvSignature?: string;
      lastContainerSessionPath?: string;
    }
  >();

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  private normalizeBridgeEnv(
    env?: Record<string, string | undefined>
  ): Record<string, string> | undefined {
    if (!env) {
      return undefined;
    }
    const entries = Object.entries(env).filter(
      ([, value]) => value !== undefined && value !== null
    ) as Array<[string, string]>;
    if (entries.length === 0) {
      return {};
    }
    return Object.fromEntries(entries);
  }

  private serializeBridgeEnv(env?: Record<string, string>): string {
    if (!env) {
      return '';
    }
    const normalized = Object.entries(env)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .sort(([a], [b]) => {
        if (a === b) {
          return 0;
        }
        return a > b ? 1 : -1;
      });
    return JSON.stringify(normalized);
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    const sessionArgMatches = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (sessionArgMatches.length > 0) {
      console.warn(
        '[CodexAdapter] Stripping session arguments from Codex provider args:',
        sessionArgMatches
      );
    }

    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      const matchedPrefix = sessionArgumentPrefixes.find(
        prefix => current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const isInteractive = typeof prompt === 'undefined';
    const shouldBypassSandbox = !sanitizedProviderArgs.some(
      arg =>
        arg === '--sandbox' ||
        arg.startsWith('--sandbox=') ||
        arg === '--dangerously-bypass-approvals-and-sandbox'
    );

    const cliArgs = isInteractive
      ? [...sanitizedProviderArgs]
      : [
          'exec',
          '--skip-git-repo-check',
          ...(shouldBypassSandbox ? ['--dangerously-bypass-approvals-and-sandbox'] : []),
          '--experimental-json',
          ...sanitizedProviderArgs,
        ];

    if (!isInteractive && prompt !== undefined) {
      cliArgs.push(prompt);
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true,
    };
  }

  getCommandSpec(
    useContainer: boolean,
    nodeExecutable: string,
    sanitized: SanitizedArgs
  ): CommandSpec {
    const cliEntry = useContainer
      ? path.posix.join('/usr/local/codex-cli', path.posix.basename(this.cliPath))
      : this.cliPath;

    return {
      commandExecutable: useContainer ? 'node' : nodeExecutable,
      commandArgs: [cliEntry, ...sanitized.cliArgs],
    };
  }

  buildConfig(params: ConfigParams): string {
    const serverName = this.generateServerName(params.agentId);
    const escapedProject = params.projectPath.replace(/"/g, '\\"');

    if (params.bridgeEnv) {
      // Config with bridge environment variables
      const envSection = Object.entries(params.bridgeEnv)
        .filter(([_, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key} = "${value}"`)
        .join('\n');

      return `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[projects."${escapedProject}"]
trust_level = "trusted"
`;
    }

    // Standard config without bridge
    return `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[projects."${escapedProject}"]
trust_level = "trusted"
`;
  }

  writeConfigToHost(params: HostConfigParams): void {
    // For Codex on host (non-container), write config to standard locations
    const codexHome = path.join(params.hostHomeDir, '.codex');
    const codexConfigDir = path.join(params.hostHomeDir, '.config', 'codex');

    // Use bridge entry path if bridge environment is provided, otherwise use standalone
    const commandPath = params.bridgeEnv ? params.mcpBridgeEntryPath : params.mcpStandalonePath;

    const configContent = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath,
      projectPath: params.containerSessionPath,
      bridgeEnv: params.bridgeEnv,
    });

    // Write to both locations for Codex
    ensureFileWithContent(path.join(codexHome, 'config.toml'), configContent);
    ensureFileWithContent(path.join(codexConfigDir, 'config.toml'), configContent);
  }

  async copyCredentials(runtime: 'podman' | 'docker', containerId: string): Promise<void> {
    if (this.credentialsAlreadyInstalled(runtime, containerId)) {
      console.log(
        `🔁 [CodexAdapter] Credentials already present in container ${containerId}, skipping copy`
      );
      return;
    }
    const hostAuthPath = path.join(os.homedir(), '.codex', 'auth.json');
    if (fs.existsSync(hostAuthPath)) {
      try {
        const buffer = fs.readFileSync(hostAuthPath);
        writeSecureCodexFile(
          runtime,
          containerId,
          path.posix.join(CONTAINER_CODEX_HOME_DIR, 'auth.json'),
          buffer,
          '600'
        );
        secureCodexDirectory(runtime, containerId, CONTAINER_CODEX_HOME_DIR);
        console.log(`✅ [CodexAdapter] Copied Codex auth.json to container`);
      } catch (copyError) {
        console.warn('⚠️  [CodexAdapter] Failed to copy auth.json (non-fatal):', copyError);
      }
    } else {
      console.log(`📝 [CodexAdapter] No auth.json found at ${hostAuthPath}, skipping`);
    }
  }

  private credentialsAlreadyInstalled(runtime: 'podman' | 'docker', containerId: string): boolean {
    const authPath = path.posix.join(CONTAINER_CODEX_HOME_DIR, 'auth.json');
    try {
      execSync(`${runtime} exec ${containerId} test -f ${shellQuote(authPath)}`, {
        stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
    }
  }

  async setupMCP(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    console.log(`📝 [CodexAdapter] Writing Codex MCP config to container ${containerId}`);
    console.log(`🔍 [CodexAdapter] Bridge entry path for container: ${params.bridgeEntryPath}`);

    // Copy MCP bridge files from host to container if they're staged outside the workspace
    if (params.hostBridgePaths) {
      console.log(`📦 [CodexAdapter] Copying MCP bridge files to container...`);
      try {
        // Extract directory paths from the container bridge entry path
        const containerBridgeDir = path.posix.dirname(params.bridgeEntryPath);

        // Create the directory in the container
        const mkdirBridgeCmd = `${runtime} exec ${containerId} mkdir -p "${containerBridgeDir}"`;
        execSync(mkdirBridgeCmd, { encoding: 'utf8' });

        // Copy the bridge entry file
        const copyBridgeCmd = `${runtime} cp "${params.hostBridgePaths.hostBridgeEntryPath}" "${containerId}:${params.bridgeEntryPath}"`;
        execSync(copyBridgeCmd, { encoding: 'utf8' });
        console.log(
          `✅ [CodexAdapter] Copied MCP bridge entry to container: ${params.bridgeEntryPath}`
        );

        // Note: We don't need to copy the standalone path here since it's only used on the host
      } catch (error) {
        console.warn(`⚠️  [CodexAdapter] Failed to copy MCP bridge files to container:`, error);
        // Continue anyway - the verification step below will catch this
      }
    } else {
      console.log(`ℹ️  [CodexAdapter] Using workspace-relative MCP bridge files (no copy needed)`);
    }

    const serverName = this.generateServerName(params.agentId);

    // Build env section for TOML
    const envSection = Object.entries(params.bridgeEnv)
      .filter(([_, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = "${value}"`)
      .join('\n');

    const configContent = `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.bridgeEntryPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[projects."/workspace"]
trust_level = "trusted"
`;

    console.log(`📄 [CodexAdapter] Config content (${configContent.length} bytes)`);
    if (process.env.AGLIT_DEBUG_CLI === '1') {
      console.log(`📄 [CodexAdapter] Full config:\n${configContent}`);
    }

    // Write config to container using exec
    try {
      writeSecureCodexFile(
        runtime,
        containerId,
        path.posix.join(CONTAINER_CODEX_HOME_DIR, 'config.toml'),
        configContent,
        '600'
      );
      writeSecureCodexFile(
        runtime,
        containerId,
        path.posix.join(CONTAINER_CODEX_CONFIG_DIR, 'config.toml'),
        configContent,
        '600'
      );
      secureCodexDirectory(runtime, containerId, CONTAINER_CODEX_HOME_DIR);
      secureCodexDirectory(runtime, containerId, CONTAINER_CODEX_CONFIG_DIR);
      console.log(`✅ [CodexAdapter] Successfully wrote Codex MCP config to container`);

      // Verify the bridge entry file exists in the container
      const verifyCmd = `${runtime} exec ${containerId} test -f "${params.bridgeEntryPath}" && echo "EXISTS" || echo "MISSING"`;
      try {
        const result = execSync(verifyCmd, { encoding: 'utf8' }).trim();
        if (result === 'MISSING') {
          console.warn(
            `⚠️  [CodexAdapter] Bridge entry file MISSING in container: ${params.bridgeEntryPath}`
          );
          console.warn(`⚠️  [CodexAdapter] This will cause MCP connection failures!`);
        } else {
          console.log(
            `✅ [CodexAdapter] Bridge entry file exists in container: ${params.bridgeEntryPath}`
          );
        }
      } catch (verifyError) {
        console.warn(
          `⚠️  [CodexAdapter] Could not verify bridge entry file in container:`,
          verifyError
        );
      }
    } catch (error) {
      console.warn('⚠️  [CodexAdapter] Failed to write Codex MCP config to container:', error);
      throw error;
    }
  }

  async writeConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    const cacheKey = `${runtime}:${containerId}`;
    const state = this.containerPreparationState.get(cacheKey) ?? {
      credentialsCopied: false,
      bridgeEntryCopied: false,
      lastSessionId: undefined,
      lastBridgeEnvSignature: undefined,
      lastContainerSessionPath: undefined,
    };

    const normalizedBridgeEnv = this.normalizeBridgeEnv(params.bridgeEnv);
    const bridgeEnvSignature = this.serializeBridgeEnv(normalizedBridgeEnv);
    const resolvedContainerPath = params.containerSessionPath ?? '';
    const hasHostBridgeOverrides =
      params.hostBridgePaths && Object.keys(params.hostBridgePaths).length > 0;

    if (
      state.bridgeEntryCopied &&
      state.lastSessionId === params.sessionId &&
      state.lastContainerSessionPath === resolvedContainerPath &&
      state.lastBridgeEnvSignature === bridgeEnvSignature &&
      !hasHostBridgeOverrides
    ) {
      console.log(`♻️ [CodexAdapter] Reusing existing MCP configuration for ${containerId}`);
    }

    const bridgeParams: ContainerConfigParams = {
      ...params,
      bridgeEnv: normalizedBridgeEnv ?? params.bridgeEnv ?? {},
      hostBridgePaths: state.bridgeEntryCopied ? undefined : params.hostBridgePaths,
    };

    await this.setupMCP(runtime, containerId, bridgeParams);
    state.bridgeEntryCopied = true;
    state.lastSessionId = params.sessionId;
    state.lastBridgeEnvSignature = bridgeEnvSignature;
    state.lastContainerSessionPath = resolvedContainerPath;

    if (!state.credentialsCopied) {
      await this.copyCredentials(runtime, containerId);
      state.credentialsCopied = true;
    } else {
      console.log(`🔁 [CodexAdapter] Credentials already present in ${containerId}, skipping copy`);
    }

    this.containerPreparationState.set(cacheKey, state);
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const env: Record<string, string> = {};

    if (context.useContainer) {
      env.CODEX_HOME = CONTAINER_CODEX_HOME_DIR;
      env.XDG_CONFIG_HOME = path.posix.join(CONTAINER_CODEX_USER_HOME_DIR, '.config');
      env.CODEX_CONFIG_DIR = CONTAINER_CODEX_CONFIG_DIR;
      env.CODEX_SESSION_PATH = context.containerSessionPath || '/workspace';
    } else {
      env.CODEX_SESSION_PATH = context.sessionPath;
    }

    env.CODEX_SESSION_ID = context.sessionId;

    return env;
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    // Codex session preparation is minimal - most setup happens in config files
    // This method is called before invocation to do any pre-flight checks
    console.log(`[CodexAdapter] Preparing session for agent ${agentId}`);
  }
}
