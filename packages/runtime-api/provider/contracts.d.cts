import type { AgentConfig } from '@aglit-ai/types';

import type { Provider as ProviderIdentifier } from '@aglit-ai/types';

export interface SanitizedArgs {
  cliArgs: string[];
  isInteractive: boolean;
  interactivePreferred: boolean;
  sandboxBehavior?: 'bypass' | 'sandbox';
  /**
   * The prompt text that triggered the invocation (non-interactive mode).
   * Providers can optionally use this for attachments or custom stdin payloads.
   */
  promptText?: string;
  nativeResumeSessionId?: string | null;
  imageAttachment?: {
    path: string;
    mimeType: string;
    prompt?: string; // The text prompt to send with the image
  };
}

export interface SanitizeArgsOptions {
  /** Code-owned eligibility; never selected by provider CLI arguments. */
  codexNativeIoEnabled?: boolean;
  codexComputerUseEnabled?: boolean;
  /** Model normalization bound to the current invocation's account. */
  normalizeCodexModel?: (model: string | undefined) => string | null;
  /** Effective request/session/agent setting resolved for this invocation. */
  reasoningEffort?: string;
  /** The chat's own compaction window in tokens; the provider default applies without it. */
  autoCompactTokens?: number | null;
  useStdinForPrompt?: boolean;
  codexResumeSessionId?: string | null;
  grokResumeSessionId?: string | null;
  hermesContinueName?: string | null;
  /** Session directory used to write Grok GROK_HOME AGENTS.md / rules. */
  grokSessionPath?: string | null;
  /** Runtime instructions for Codex developer_instructions or Grok AGENTS.md. */
  developerInstructions?: string | null;
}

export interface CommandSpec {
  commandExecutable: string;
  commandArgs: string[];
  /** Native conversation input is sent over the provider protocol, never argv or tool output. */
  codexNativeInput?: {
    ambientContext?: { localTimeZone?: string; terminalSessionActive?: boolean };
    coldDeveloperInstructions?: string;
    prompt: string;
    clientUserMessageId?: string;
    resumeSessionId?: string | null;
    resumeRolloutPath?: string;
    nativeModelProvider?: string;
    deviceNativeExecution?: boolean;
    developerInstructions?: string;
    imagePath?: string;
  };
}

export interface ConfigParams {
  shareCodexHistoryIndex?: boolean;
  /** Backend-admitted original native provider identity; endpoint/auth still belong to the broker. */
  nativeHistoryModelProvider?: string;
  /** Only for the live Aglit owner that registered this thread's dynamic tools. */
  reuseResidentDynamicTools?: boolean;
  nativeHistoryModelBaseUrl?: string;
  /** Current runtime instructions delivered through the provider's developer channel. */
  developerInstructions?: string;
  employeeId: string;
  sessionId: string;
  commandPath: string;
  projectPath: string;
  hostHomeDir?: string;
  env?: Record<string, string | undefined>;
}

export interface HostConfigParams {
  shareCodexHistoryIndex?: boolean;
  nativeHistoryModelProvider?: string;
  /** Keep a normal resume config ready if the original live thread cannot be retained. */
  onColdResumeConfig?: (restore: () => void) => void;
  nativeHistoryModelBaseUrl?: string;
  /** Current runtime instructions delivered through the provider's developer channel. */
  developerInstructions?: string;
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  mcpStandalonePath: string;
  appPath: string;
  hostHomeDir: string;
  env?: Record<string, string | undefined>;
}

export interface PrepareSessionContext {
  env?: Record<string, string | undefined>;
  recordTiming?: (phase: string, elapsedMs: number) => void;
}

export interface StreamEventContext {
  sessionId: string;
  safeWrite: (payload: Record<string, unknown>) => void;
  logAssistantMessage: (
    text: string,
    options?: {
      metadata?: Record<string, unknown>;
      skipConversationLog?: boolean;
      /** The same creation timestamp used by the published message. */
      timestamp?: string;
    }
  ) => void;
  appendAssistantOutput: (chunk: string) => void;
}

export interface AdapterInvocationContext {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  /** Directory in which native provider commands execute. */
  workingDirectory?: string;
  toolUseDir: string;
  safeWrite: (payload: Record<string, unknown>) => void;
  logAssistantMessage: (
    content: string,
    options?: {
      metadata?: Record<string, unknown>;
      skipConversationLog?: boolean;
      /** The same creation timestamp used by the published message. */
      timestamp?: string;
    }
  ) => void;
  appendAssistantOutput: (chunk: string) => void;
  getAssistantOutput: () => string;
  /** Count of canonical successful reply receipts for this request, never provider prose. */
  getAuditedReplyRevision?: () => number;
  requestAbortDueToToolError: (toolName?: string) => void;
  /**
   * Optional direct stdin write hook for interactive provider recovery flows.
   */
  writeToProcess?: (chunk: string) => void;
  verboseLog: (...args: Parameters<typeof console.log>) => void;
  runtimeState: Record<string, unknown>;
  /**
   * The signal that terminated the process, if any.
   * Set when the process is killed (e.g., SIGTERM when user stops the session).
   * Null if the process exited normally.
   */
  exitSignal?: string | null;
}

export interface InvocationStartPayload {
  prompt?: string;
}

export type ProviderEventType = 'provider_error' | 'provider_quota_exceeded';

export interface ProviderEventPayload {
  type: ProviderEventType;
  message: string;
  details?: Record<string, unknown>;
}

export interface ProcessExitResult {
  assistantResponse?: string;
  providerEvent?: ProviderEventPayload;
}

export interface StreamEventResult {
  handled: boolean;
  suppressDefault?: boolean;
}

export interface EnvironmentContext {
  sessionPath: string;
  sessionId: string;
  employeeId: string;
  workingDirectory: string;
}

export interface ProviderPlanInfo {
  isPaidPlan: boolean;
  planLabel?: string | null;
  priority: number;
  source?: string | null;
}

/**
 * Codex harness boundary. Account/model admission and platform capabilities
 * are initialized separately from the native conversation protocol.
 */
export interface HarnessAdapter {
  readonly provider: ProviderIdentifier;
  readonly displayName?: string;

  /**
   * Whether the currently configured account or auth mode is a paid plan.
   */
  isPaidPlan(): boolean;

  /**
   * Return normalized plan metadata so Aglit can rank providers by tier.
   */
  getPlanInfo(): ProviderPlanInfo;

  /**
   * Sanitize and prepare CLI arguments for the provider
   */
  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    options?: SanitizeArgsOptions
  ): SanitizedArgs;

  /**
   * Get the command specification (executable + args) for running the provider
   */
  getCommandSpec(
    nodeExecutable: string,
    sanitized: SanitizedArgs
  ): Promise<CommandSpec> | CommandSpec;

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
    employeeId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string,
    context?: PrepareSessionContext
  ): void | Promise<void>;

  /**
   * Generate MCP server name for this agent
   */
  generateServerName(employeeId: string): string;

  /**
   * Optional hook to normalize provider-specific streaming events
   */
  handleStreamEvent?(event: any, context: StreamEventContext): StreamEventResult | null;

  /**
   * Attach an image to the provider invocation
   * Returns modified args/config for the provider to handle the image
   */
  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs;

  /**
   * Write initial stdin content for non-interactive mode with image attachments
   * Returns the content to write, or null if no stdin write needed
   */
  buildStdinContent(imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null;

  /**
   * Optional hook for injecting provider-specific guardrails about tool usage.
   * Implementations can return a short instruction string that will be appended
   * to the system prompt (interactive sessions) or the one-shot prompt.
   */
  getProviderToolGuardrail?(params: {
    agentConfig?: AgentConfig | null;
    allowedToolIds?: string[];
    disableTools?: boolean;
  }): string | null;

  /**
   * Optional hook invoked when an invocation is about to start
   */
  handleInvocationStart?(payload: InvocationStartPayload, context: AdapterInvocationContext): void;

  /**
   * Optional hook invoked for provider-emitted JSON events
   */
  handleInvocationEvent?(event: any, context: AdapterInvocationContext): StreamEventResult | null;

  /**
   * Optional hook invoked when the provider process exits
   */
  handleProcessExit?(context: AdapterInvocationContext): ProcessExitResult | void;
  /** Drain provider-native evidence before session finalization. Does not rerun native actions. */
  flushPostToolResults?(context: AdapterInvocationContext): Promise<void>;
}
