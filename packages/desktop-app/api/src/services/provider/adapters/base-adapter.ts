import type { ProviderIdentifier } from '../provider-invocation-service';

export interface SanitizedArgs {
  cliArgs: string[];
  isInteractive: boolean;
  interactivePreferred: boolean;
}

export interface CommandSpec {
  commandExecutable: string;
  commandArgs: string[];
}

export interface ConfigParams {
  agentId: string;
  sessionId: string;
  commandPath: string;
  projectPath: string;
  bridgeEnv?: Record<string, string | undefined>;
}

export interface HostConfigParams {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  containerSessionPath: string;
  mcpStandalonePath: string;
  mcpBridgeEntryPath: string;
  appPath: string;
  hostHomeDir: string;
  bridgePaths?: {
    hostBridgeEntryPath: string;
    hostStandalonePath: string;
    containerBridgeEntryPath: string;
    containerStandalonePath: string;
    containerNodePath?: string;
  } | null;
  bridgeEnv?: Record<string, string | undefined>;
}

export interface ContainerConfigParams {
  agentId: string;
  sessionId: string;
  containerSessionPath: string;
  bridgeEntryPath: string;
  bridgeEnv: Record<string, string | undefined>;
  hostBridgePaths?: {
    hostBridgeEntryPath: string;
    hostStandalonePath: string;
  };
}

export interface StreamEventContext {
  sessionId: string;
  safeWrite: (payload: Record<string, unknown>) => void;
  logAssistantMessage: (text: string) => void;
  appendAssistantOutput: (chunk: string) => void;
}

export interface StreamEventResult {
  handled: boolean;
  suppressDefault?: boolean;
}

export interface EnvironmentContext {
  sessionPath: string;
  sessionId: string;
  agentId: string;
  workingDirectory: string;
  useContainer: boolean;
  containerSessionPath?: string;
}

/**
 * Provider adapter interface for handling provider-specific logic
 * Each provider (Codex, Claude) implements this interface
 */
export interface ProviderAdapter {
  readonly provider: ProviderIdentifier;

  /**
   * Sanitize and prepare CLI arguments for the provider
   */
  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs;

  /**
   * Get the command specification (executable + args) for running the provider
   */
  getCommandSpec(
    useContainer: boolean,
    nodeExecutable: string,
    sanitized: SanitizedArgs
  ): CommandSpec;

  /**
   * Build configuration content for the provider
   * Returns string (TOML) for Codex, object (JSON) for Claude
   */
  buildConfig(params: ConfigParams): string | object;

  /**
   * Write configuration files to host filesystem
   */
  writeConfigToHost(params: HostConfigParams): void;

  /**
   * Write configuration files to a running container
   */
  writeConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void>;

  /**
   * Copy ONLY authentication credentials to container (no config files)
   * Used for standalone terminal sessions where MCP bridge is not needed
   */
  copyCredentials(
    runtime: 'podman' | 'docker',
    containerId: string,
    cachedFingerprint?: string | null
  ): Promise<string | null>;

  /**
   * Setup MCP server configuration in container
   * Used when provider invocation requires MCP bridge for agent communication
   */
  setupMCP(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void>;

  /**
   * Build environment variables specific to this provider
   */
  buildEnvironment(context: EnvironmentContext): Record<string, string>;

  /**
   * Prepare session-specific setup for the provider
   * Called before starting the provider invocation
   */
  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void;

  /**
   * Generate MCP server name for this agent
   */
  generateServerName(agentId: string): string;

  /**
   * Optional hook to normalize provider-specific streaming events
   */
  handleStreamEvent?(event: any, context: StreamEventContext): StreamEventResult | null;
}
