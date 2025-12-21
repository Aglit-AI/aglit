import { ExtendedJSONSchema } from './api';
import type {
  AgentAsset,
  AgentConfigReference,
  AgentExamplePhrase,
  AgentToolSettings,
} from './generated/agent-interface';
import type { ProviderModelSettings } from './provider-types';

export interface AgentSecurityConfig {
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
  | 'finalize_message'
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

export interface AgentTool {
  id: string;
  name: string;
  description: string;
  providerId?: string;
  category?: string;
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
  security?: string | Record<string, unknown>;
}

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

// New consolidated tool context structure
/**
 * Extends schema-derived AgentToolSettings with runtime metadata.
 */
export interface AgentToolContext extends AgentToolSettings {
  // Tool metadata with schemas (from tools array, indexed by ID)
  toolMetadata?: AgentTool;

  // Tags for organizing and filtering tools
  tags?: string[];

  // Category for the tool (defaults to provider name for 3P MCP tools)
  category?: string;

  // Delegate-specific configuration: allowed target agents for delegation flows
  delegateTargets?: Array<{
    id: string;
    name: string;
  }>;

  // Override timeout for this tool (seconds); null/undefined inherits agent/global
  timeoutSeconds?: number | null;

  // Aglit-specific tool safety controls
  x_aglit_ai_requires_approval?: boolean;
  x_aglit_ai_tool_reason?: boolean | string;
}

/**
 * Restricts agent usage to specific teammates or domains.
 */
export interface AgentAccessControl {
  /** Explicit list of email addresses allowed to run or edit the agent. */
  allowedEmails: string[];
  /**
   * Domain allowlist (e.g., `example.com`). Users matching one of these domains
   * can interact with the agent unless explicitly restricted elsewhere.
   */
  allowedDomains: string[];
}

/**
 * Tracks the source of an imported resource (agent, profile, tool).
 * When present, indicates the resource was imported from an external source.
 */
export interface ImportSource {
  /** Original resource ID from the source */
  agentId: string;
  /** ISO timestamp when the resource was imported */
  importedAt: string;
  /** Original URL from which the resource was imported */
  sourceUrl?: string;
}

/**
 * API credential issued for a given agent.
 */
export interface ApiKey {
  /** Unique identifier for this API key record. */
  id: string;
  /** Human-friendly label shown in the UI. */
  name: string;
  /** The actual secret value used for authentication. */
  key: string;
  /** ISO timestamp when the key was created. */
  createdAt: string;
  /** ISO timestamp of the most recent usage, if available. */
  lastUsed?: string;
}

/**
 * Persisted configuration for an agent, including metadata, tools, and security posture.
 */
export interface AgentConfig
  extends Omit<
      AgentConfigReference,
      'toolIds' | 'toolIdToAgentSpecificToolContext' | 'examplePhrases' | 'provider' | 'model'
    > {
  /** Stable identifier for the agent (UUID). */
  id: string;
  /** Ordered list of tool IDs enabled for this agent. */
  toolIds: ToolIdentifier[];

  /** Per-tool configuration overrides scoped to this agent. */
  toolIdToAgentSpecificToolContext?: Partial<Record<string, AgentToolContext>>;

  /** Explicit provider/model selections for this agent. */
  providerSettings?: ProviderModelSettings;

  /** Current version number of the agent configuration. */
  version?: number;

  /** Supporting resources associated with this agent. */
  assets?: AgentAsset[];
  /**
   * Maximum time (in seconds) a tool is allowed to run before it is aborted.
   * Use null for no limit, or omit to inherit the global default.
   */
  toolTimeoutSeconds?: number | null;

  /**
   * Maximum size (in bytes) for tool response content before truncation.
   * Defaults to 10KB (10240 bytes). Set to null for no limit.
   */
  maxToolResponseSize?: number | null;

  /**
   * Allows this agent to store up to 5KB of cross-session memory via p1_system_finalize_message.
   * Set to false to disable memory rewrites for this agent.
   */
  memoryEnabled?: boolean;

  /**
   * Maximum number of assistant turns (thoughts) allowed before forcibly terminating the
   * provider invocation. This prevents runaway sessions that waste quota. The counter
   * resets when a user sends a new message. Defaults to 200. Set to null for no limit.
   */
  maxThinkingChain?: number | null;

  /** Security policy controlling what the agent is permitted to do. */
  securityConfig?: AgentSecurityConfig;

  /** Optional allowlist restrictions for agent access. */
  accessControl?: AgentAccessControl;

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
  /** When true, hide this agent from standard UI listings. */
  hidden?: boolean;
  /** When true, the agent can be managed but cannot be launched. */
  disabled?: boolean;
  /** Indicates whether the agent shipped with the product (immutable). */
  isDefault?: boolean;
  /** ISO timestamp marking when the agent was deleted. Used for tombstones of default agents. */
  deletedAt?: string;
  /** Arbitrary labels used for search/filtering. */
  tags?: string[];

  /** Example queries users can click to start interacting with the agent. */
  examplePhrases?: AgentExamplePhrase[];

  /** Optional grouped provider/model settings. */
  providerModelSettings?: ProviderModelSettings;

  /**
   * Tracks the source of an imported agent. When present, indicates the agent was
   * imported from an external source (store or another user's published agent).
   */
  importSource?: ImportSource;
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
    const setting = context[toolId]?.autoExecute;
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

export type { AgentConfigReference, AgentExamplePhrase, AgentToolSettings, ToolId };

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
