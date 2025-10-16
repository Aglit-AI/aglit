import type { ProviderIdentifier } from '../provider-invocation-service';

export interface SanitizedArgs {
  cliArgs: string[];
  isInteractive: boolean;
  interactivePreferred: boolean;
  sandboxBehavior?: 'bypass' | 'sandbox';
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
  env?: Record<string, string | undefined>;
}

export interface HostConfigParams {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  mcpStandalonePath: string;
  appPath: string;
  hostHomeDir: string;
  env?: Record<string, string | undefined>;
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
  terminalProfileSummary?: string | null;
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
  getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec;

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
