// ExtendedJSONSchema now used only in generated types
import type { components } from './generated/desktop-api-types';
import type {
  AgentAssetDef,
  AgentConfigDef,
  AgentTool,
  AgentToolContext,
  P1AgentExamplePhrase,
  AgentScenario,
} from './generated/tool-schemas';
import type { OrgRole } from './roles';
import type { HarnessId, ProviderModelSettings } from './provider-types';
import type { LocalizedString } from './tools/tools';

// Re-export legacy aliases for backwards compatibility
export type AgentAsset = AgentAssetDef;
export type AgentConfigReference = AgentConfigDef;
export type AgentExamplePhrase = P1AgentExamplePhrase;
export type AgentToolSettings = AgentToolContext;

export interface AgentSecurityConfig extends Record<string, unknown> {
  /** Execution mode - always 'real-machine' now that VMs are removed */
  mode?: 'real-machine';
  /**
   * Reference to browser profile for sandboxed browsing.
   * Should be explicitly set - if undefined, defaults to NO_SANDBOX profile.
   */
  browserProfileId?: string;
  /**
   * Reference to terminal/container profile for sandboxed shell execution.
   * Should be explicitly set - if undefined, defaults to NO_SANDBOX profile.
   */
  terminalProfileId?: string;
  /**
   * Reference to desktop/app automation profile controlling allowed bundle IDs.
   * Should be explicitly set - if undefined, defaults to ALL_APPS_AND_DESKTOP profile.
   */
  desktopAppProfileId?: string;

  browserPreferences?: {
    userAgent?: string;
    viewport: { width: number; height: number };
    extensions?: string[];
  };

  terminalPreferences?: {
    shell: '/bin/bash' | '/bin/zsh' | '/bin/sh';
    workingDirectory: string;
    environmentVariables: Record<string, string>;
  };
}

// Strongly typed tool names shared across clients
export type ToolName =
  | 'google_calendar_list'
  | 'google_drive_list'
  | 'google_drive_read_file'
  | 'google_drive_write_file'
  | 'gmail_list_messages'
  | 'gmail_send_message'
  | 'google_gmail_list'
  | 'google_gmail_send'
  | 'google_find_contact'
  | 'get_system_prompt'
  | 'conversation_complete'
  | 'cite_document'
  | 'list_tool_names'
  | 'get_tool_details'
  | 'execute_tool'
  | 'create_agent'
  | 'update_agent'
  | 'list_agents'
  | 'get_agent'
  | 'create_tool'
  | 'search_conversation'
  | 'delegate'
  | 'open_browser'
  | 'navigate'
  | 'click'
  | 'type'
  | 'close_browser'
  | 'snapshot'
  | 'list_windows'
  | 'list_tabs'
  | 'open_tab'
  | 'close_tab'
  | 'switch_tab'
  | 'start_recording'
  | 'stop_recording'
  | 'update_tool'
  | 'test_tool'
  | 'navigate_to_url'
  | 'click_element'
  | 'fill_input'
  | 'get_text_content'
  | 'get_page_title'
  | 'get_page_url'
  | 'take_screenshot'
  | 'close_browser_session'
  | 'close_all_browser_sessions'
  | 'browse_website'
  | 'close_browser_mcp'
  | 'find_element_by_description'
  | 'type_text'
  | 'wait_for_element'
  | 'screenshot'
  | 'execute_javascript'
  | 'get_console_logs'
  | 'search_network_logs'
  | 'get_network_log_details'
  | 'get_accessibility_tree'
  | 'get_page_elements'
  | 'input_text'
  | 'scroll_page'
  | 'extract_page_content'
  | 'start_record'
  | 'end_record'
  | 'claude_code'
  | 'gemini_code'
  | 'terminal_session'
  | 'terminal_file_write'
  | 'terminal_file_update'
  | 'github_operations'
  | 'github_create_pr_with_media'
  | 'codex_execute'
  | 'codex_agent_select'
  | 'codex_config';

// Import strongly-typed tool IDs (auto-generated from actual tool implementations)
import type { ToolId } from './generated/tool-ids';

export type ToolIdentifier = ToolId;

// AgentTool is now generated from schema in generated/tool-schemas.ts
// Re-exported from index.ts via export * from './generated/tool-schemas'

/**
 * Evaluation submitted for agents or tools
 */
export interface AgentToolEvaluation {
  id: string;
  targetType: 'agent' | 'tool';
  targetId: string; // Agent ID or Tool ID
  evaluation: string;
  createdAt: string;
  addressed: boolean;
  addressedAt?: string;
  metadata?: {
    version?: string;
    chatId?: string;
    id?: string;
    sessionId?: string;
    summary?: string;
    subscores?: Record<string, any>;
    [key: string]: any;
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Prompt Set Versioning & Evaluation Run Types
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Status of an individual prompt within an evaluation run.
 */
export type PromptEvaluationStatus = 'not_evaluated' | 'in_progress' | 'evaluated' | 'errored';

/**
 * Result of evaluating a single prompt.
 */
export interface PromptEvaluationResult {
  /** Unique ID of this prompt within the prompt set */
  promptId: string;
  /** The actual prompt text */
  promptText: string;
  /** Current evaluation status */
  status: PromptEvaluationStatus;
  /** Session ID where this prompt was executed (for viewing transcript) */
  sessionId?: string;
  /** Overall score from 0-100 for this prompt */
  score?: number;
  /** Error message if status is 'errored' */
  errorMessage?: string;
  /** ISO timestamp when evaluation started */
  startedAt?: string;
  /** ISO timestamp when evaluation completed or errored */
  completedAt?: string;
  /** Duration in milliseconds */
  durationMs?: number;
  /** Additional metadata from finalization */
  metadata?: Record<string, unknown>;
  /** URL to proof screenshot/live stream snapshot showing task completion */
  proofAssetUrl?: string;
  /** Stream ID for the proof (used to fetch latest frame) */
  proofStreamId?: string;
}

/**
 * A single prompt within a prompt set.
 */
export interface PromptSetPrompt {
  /** Unique ID of this prompt */
  id: string;
  /** The prompt text */
  text: string;
  /** Order in which to run (0-indexed) */
  order: number;
}

/**
 * A versioned collection of prompts for evaluation.
 */
export interface PromptSetVersion {
  /** Unique ID of this prompt set version */
  id: string;
  /** Human-readable name (e.g., "benchmark-v1.0", "regression-tests-v2") */
  name: string;
  /** Optional description of this prompt set */
  description?: string;
  /** Version number (auto-incremented for same name) */
  version: number;
  /** ISO timestamp when this version was created */
  createdAt: string;
  /** The prompts in this version */
  prompts: PromptSetPrompt[];
  /** Total number of prompts */
  totalPrompts: number;
  /** Whether this version is archived/immutable */
  isArchived?: boolean;
}

/**
 * Status of an evaluation run.
 */
export type EvaluationRunStatus =
  | 'pending' // Created but not started
  | 'running' // Currently executing prompts
  | 'paused' // Paused mid-run (can resume)
  | 'completed' // All prompts evaluated successfully
  | 'failed' // Run stopped due to unrecoverable error
  | 'cancelled'; // User cancelled the run

/**
 * An execution of a prompt set version against an agent.
 */
export interface EvaluationRun {
  /** Unique ID of this run */
  id: string;
  /** Agent being evaluated */
  agentId: string;
  /** Version of the agent at run start */
  agentVersion?: number;
  /** Reference to the prompt set version */
  promptSetVersionId: string;
  /** Snapshot of prompt set name for display */
  promptSetName: string;
  /** Provider used for this run */
  provider: string;
  /** Overall run status */
  status: EvaluationRunStatus;
  /** ISO timestamp when run was created */
  createdAt: string;
  /** ISO timestamp when run was started */
  startedAt?: string;
  /** ISO timestamp when run completed/failed/cancelled */
  completedAt?: string;
  /** Index of next prompt to run (for resuming) */
  currentPromptIndex: number;
  /** Total prompts in this run */
  totalPrompts: number;
  /** Count of evaluated prompts */
  evaluatedCount: number;
  /** Count of errored prompts */
  erroredCount: number;
  /** Per-prompt results */
  results: PromptEvaluationResult[];
  /** Aggregate score across all evaluated prompts */
  aggregateScore?: number;
  /** Error that caused run failure (if status is 'failed') */
  fatalError?: {
    message: string;
    stack?: string;
    occurredAt: string;
  };
  /** Checkpoint for resuming after crash */
  checkpoint?: {
    lastSuccessfulPromptIndex: number;
    savedAt: string;
  };
}

/**
 * Mode for running evaluations.
 */
export type EvaluationRunMode =
  | 'all' // Reset and run all prompts
  | 'failed_only' // Only run errored prompts
  | 'unevaluated_only'; // Only run not_evaluated prompts

// AgentToolContext is now generated from schema in generated/tool-schemas.ts
// Re-exported from index.ts via export * from './generated/tool-schemas'

/**
 * Restricts agent usage to specific teammates or domains.
 * Sourced from OpenAPI schema types (SSOT).
 */

/**
 * Tracks the source of an imported resource (agent, profile, tool).
 * Sourced from OpenAPI schema types (SSOT).
 */
export type ImportSource = components['schemas']['ImportSource'];

/**
 * API credential issued for a given agent.
 * Sourced from OpenAPI schema types (SSOT).
 */
export type ApiKey = components['schemas']['ApiKey'];

/**
 * Persisted configuration for an agent, including metadata, tools, and security posture.
 */
export interface AgentDesignArtifact {
  /** Stable identifier used for selection and analytics. */
  id: string;
  /** Human-readable artifact title. */
  title: string;
  /** Short explanation of what the artifact contains. */
  description?: string;
  /** Determines whether the artifact opens externally or expands as a diagram. */
  kind: 'document' | 'diagram';
  /** Reviewable external URL for documents. */
  url?: string;
  /** Inline diagram source, such as Mermaid text. */
  content?: string;
}

export interface AgentConfig extends Omit<
  AgentConfigReference,
  | 'toolIds'
  | 'toolIdToAgentSpecificToolContext'
  | 'examplePhrases'
  | 'introductionPhrases'
  | 'provider'
  | 'model'
> {
  /** Stable identifier for the agent (UUID). */
  id: string;
  /**
   * Optional base agent to inherit from.
   * Inheritance is limited to one level deep.
   */
  baseAgentId?: string;
  /**
   * Optional prompt content to append to the resolved base system prompt.
   * If `systemPrompt` is set, it overrides base prompt text and this field is ignored.
   */
  extendedSystemPrompt?: string;
  /** Ordered list of tool IDs enabled for this agent. */
  toolIds: ToolIdentifier[];

  /** Manager vs individual contributor. Drives default tool/action packs. */
  orgRole?: OrgRole;

  /** Per-tool configuration overrides scoped to this agent. */
  toolIdToAgentSpecificToolContext?: Partial<Record<string, AgentToolContext>>;

  /** Explicit provider/model selections for this agent. */
  providerSettings?: ProviderModelSettings;

  /**
   * When set, this agent uses the named harness instead of a provider adapter.
   * Sibling of providerSettings, not nested inside it.
   */
  harness?: HarnessId;

  /** Current version number of the agent configuration. */
  version?: number;

  /** Supporting resources associated with this agent. */
  assets?: AgentAsset[];
  /** Reviewable product and architecture artifacts surfaced in Agent Settings. */
  designArtifacts?: AgentDesignArtifact[];
  /**
   * Maximum time (in seconds) a tool is allowed to run before it is aborted.
   * Use null for no limit, or omit to inherit the global default.
   */
  toolTimeoutSeconds?: number | null;

  /**
   * Maximum size (in bytes) for tool response content before truncation.
   * Defaults to 20KB (20480 bytes). Set to null for no limit.
   */
  maxToolResponseSize?: number | null;

  /**
   * Allows this agent to store up to 5KB of cross-session memory via p1_system respond_to_user.
   * Set to false to disable memory rewrites for this agent.
   */
  memoryEnabled?: boolean;

  /**
   * When true, new sessions for this agent start with autoApproveTools enabled unless the
   * session creator explicitly overrides the setting.
   */
  enableAutopilotByDefault?: boolean;

  /**
   * Agent-specific instructions for scoring tool risk in Intelligent Approval mode.
   */
  riskInstructions?: string;

  /**
   * Maximum number of assistant turns (thoughts) allowed before forcibly terminating the
   * provider invocation. This prevents runaway sessions that waste quota. The counter
   * resets when a user sends a new message. Defaults to 200. Set to null for no limit.
   */
  maxThinkingChain?: number | null;

  /** Security policy controlling what the agent is permitted to do. */
  securityConfig?: AgentSecurityConfig;

  /** Whether remote MCP connector access is enabled for this agent (for Claude Web/Mobile, ChatGPT, etc.). */
  remoteMcpEnabled?: boolean;
  /** Whether remote public chat interface is enabled (anonymous share link). */
  remotePublicChatEnabled?: boolean;
  /** Domain associated with remote public chat access, when available. */
  remotePublicChatDomain?: string;
  /** Preferred domain/URL for public chat access. */
  remotePublicChatUrl?: string | null;
  /** Public key used to secure remote access. */
  remoteAccessPublicKey?: string;

  /** Longer description shown in detail views. */
  description?: string;

  /** Localized agent names by language code (optional). */
  localizedName?: LocalizedString;
  /** Localized agent descriptions by language code (optional). */
  localizedDescription?: LocalizedString;

  /** When true, hide this agent from standard UI listings. */
  hidden?: boolean;
  /** When true, the agent can be managed but cannot be launched. */
  disabled?: boolean;
  /** When true, prewarm a hidden session at startup to reduce first-turn latency. */
  prewarmOnStartup?: boolean;
  /** Indicates whether the agent shipped with the product (immutable). */
  isDefault?: boolean;
  /** ISO timestamp marking when the agent was deleted. Used for tombstones of default agents. */
  deletedAt?: string;
  /** Arbitrary labels used for search/filtering. */
  tags?: string[];

  /** Example queries users can click to start interacting with the agent. */
  examplePhrases?: AgentExamplePhrase[];
  /** Short greetings used when entering voice mode. */
  introductionPhrases?: string[];
  /** Optional launchable scenarios attached to this agent. */
  scenarios?: AgentScenario[];
  /** Pre-cached filler phrases the agent can use while processing complex tasks. */
  fillerPhrases?: string[];
  /**
   * Random greetings spoken when summoned with just the wake word (no message).
   * Supports namespace markers like ${knowledge:firstName}, ${action:greet}, ${emotion:happy}.
   */
  greetingPhrases?: string[];
  /**
   * Phrases spoken when user sends a message while a session is already active.
   * The message is queued and one of these phrases is spoken to acknowledge.
   */
  queuedMessagePhrases?: string[];
  /** Wake words to activate voice mode for this agent. Include ASR variations (e.g., "Aglit", "Aglet"). */
  wakeWords?: string[];

  /** Optional grouped provider/model settings. */
  providerModelSettings?: ProviderModelSettings;

  /**
   * Tracks the source of an imported agent. When present, indicates the agent was
   * imported from an external source (store or another user's published agent).
   */
  importSource?: ImportSource;

  /**
   * User-defined facts that persist across sessions and cannot be overwritten by the LLM.
   * These are immutable from the LLM's perspective and take precedence over dynamic memories.
   * Example: "I live in San Francisco", "My dog's name is Max", "I prefer metric units"
   */
  facts?: AgentFact[];
}

/**
 * A user-defined fact that the agent should always remember.
 * Facts are immutable from the LLM's perspective.
 */
export interface AgentFact {
  /** Unique identifier for this fact */
  id: string;
  /** The fact content */
  content: string;
  /** Optional category for organization (e.g., "preferences", "personal", "work") */
  category?: string;
  /** ISO timestamp when the fact was created */
  createdAt: string;
  /** ISO timestamp when the fact was last updated */
  updatedAt: string;
}

// Helper functions for managing the consolidated structure
export const AgentConfigHelpers = {
  /**
   * Gets tool context (custom description) with fallback to default
   */
  getToolContext(agentConfig: AgentConfig, toolId: string, defaultContext?: string): string {
    const context: Partial<Record<string, AgentToolContext>> =
      agentConfig.toolIdToAgentSpecificToolContext ?? {};
    const customDescription = context[toolId]?.customDescription;
    return customDescription || defaultContext || `Use the ${toolId} tool`;
  },

  /**
   * Gets auto-execute setting
   */
  getAutoExecute(agentConfig: AgentConfig, toolId: string): boolean | string[] {
    const context: Partial<Record<string, AgentToolContext>> =
      agentConfig.toolIdToAgentSpecificToolContext ?? {};
    const setting = context[toolId]?.isReadOnly;
    if (typeof setting === 'boolean') {
      return setting;
    }
    if (Array.isArray(setting)) {
      return setting.filter((value): value is string => typeof value === 'string');
    }
    return false;
  },

  /**
   * Gets security settings
   */
  getSecuritySettings(agentConfig: AgentConfig, toolId: string): Record<string, any> | undefined {
    const context: Partial<Record<string, AgentToolContext>> =
      agentConfig.toolIdToAgentSpecificToolContext ?? {};
    return context[toolId]?.securitySettings;
  },

  /**
   * Gets tool metadata
   */
  getToolMetadata(agentConfig: AgentConfig, toolId: string): AgentTool | undefined {
    const context: Partial<Record<string, AgentToolContext>> =
      agentConfig.toolIdToAgentSpecificToolContext ?? {};
    return context[toolId]?.toolMetadata;
  },

  /**
   * Gets fixed input values
   */
  getFixedInputs(agentConfig: AgentConfig, toolId: string): Record<string, any> | undefined {
    const context: Partial<Record<string, AgentToolContext>> =
      agentConfig.toolIdToAgentSpecificToolContext ?? {};
    return context[toolId]?.fixedInputs;
  },

  /**
   * Updates tool context in the consolidated structure
   */
  updateToolContext(
    agentConfig: AgentConfig,
    toolId: string,
    updates: Partial<AgentToolContext>
  ): AgentConfig {
    const context: Partial<Record<string, AgentToolContext>> =
      agentConfig.toolIdToAgentSpecificToolContext ?? {};
    const currentContext = context[toolId] || {};

    return {
      ...agentConfig,
      toolIdToAgentSpecificToolContext: {
        ...context,
        [toolId]: {
          ...currentContext,
          ...updates,
        },
      },
    };
  },
};

export type { ToolId };

export interface AgentMetadata {
  id: string;
  name: string;
  systemPrompt?: string;
  shortDescription?: string;
  examplePhrases?: AgentExamplePhrase[];
  picture?: string;
  categories?: string[];
}

// API Response types
export interface AgentToolsResponse {
  tools: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;

  // Consolidated tool context structure
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;

  total: number;
  agentId: string;
}

export interface AgentContextsResponse {
  // Consolidated tool context structure
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;
  contexts?: Record<string, string>;
}

export interface UserToolsResponse {
  tools: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
}

export interface AgentToolsListResponse {
  tools: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
}

export interface AllToolsResponse {
  tools: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
  availableTools?: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
}

export interface ToolCategoriesResponse {
  categories: Array<{
    category: string;
    count: number;
  }>;
}

export interface AvailableToolsResponse {
  tools: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
  availableTools?: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
  unavailableTools: Array<{
    id: string;
    name: string;
    description: string;
    providerId?: string;
    category?: string;
  }>;
}

// OAuth response types
export interface ConnectionsResponse {
  connections: Array<{
    id: string;
    providerId: string;
    providerName: string;
    createdAt: string;
    updatedAt: string;
  }>;
}

export interface ProvidersResponse {
  providers: Array<{
    id: string;
    name: string;
    scopes: string[];
  }>;
}

export interface RevokeConnectionResponse {
  success: boolean;
}

// Agent Versioning Types
export interface AgentVersion extends AgentConfig {
  version: number;
  createdAt: string;
  createdBy: string;
  changelog?: string;
  parentVersion?: number;
}

export interface AgentVersionHistory {
  agentId: string;
  versions: AgentVersion[];
  currentVersion: number;
}

// Version comparison and delta types
export interface AgentVersionDelta {
  fromVersion: number;
  toVersion: number;
  changes: VersionChange[];
  summary: {
    added: number;
    removed: number;
    modified: number;
    unchanged: number;
  };
}

export interface VersionChange {
  field: keyof AgentConfig;
  type: 'added' | 'removed' | 'modified';
  oldValue?: any;
  newValue?: any;
  description: string;
}

// Version comparison API types
export interface CompareVersionsRequest {
  agentId: string;
  fromVersion: number;
  toVersion: number;
}

export interface CompareVersionsResponse {
  agentId: string;
  delta: AgentVersionDelta;
}
