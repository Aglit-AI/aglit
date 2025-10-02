
import { ExtendedJSONSchema } from './api';
import type { AgentSecurityConfig } from './vm-types';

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
  | 'list_tabs'
  | 'open_tab'
  | 'close_tab'
  | 'switch_tab'
  | 'start_recording'
  | 'stop_recording'
  | 'list_user_tools'
  | 'get_user_tool'
  | 'update_user_tool'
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
  | 'open_terminal'
  | 'terminal_type'
  | 'view_terminal'
  | 'close_terminal'
  | 'terminal_snapshot'
  | 'github_operations'
  | 'github_create_pr_with_media'
  | 'codex_execute'
  | 'codex_agent_select'
  | 'codex_config';

export type ToolIdentifier = ToolName | string;

export interface AgentTool {
  id: string;
  name: string;
  description: string;
  providerId?: string;
  category?: string;
  inputSchema?: ExtendedJSONSchema;
  outputSchema?: ExtendedJSONSchema;
}

// New consolidated tool context structure
export interface AgentToolContext {
  // Custom tool description (replaces contextsByTool entries)
  customDescription?: string;

  // Security settings and configuration flags (replaces toolFlags entries)
  securitySettings?: Record<string, any>;

  // Tool metadata with schemas (from tools array, indexed by ID)
  toolMetadata?: AgentTool;

  // Auto-execution setting (replaces autoExecuteTools entries)
  autoExecute?: boolean;

  // Fixed input values that are pre-configured for this agent
  fixedInputs?: Record<string, any>;

  // Tags for organizing and filtering tools
  tags?: string[];

  // Category for the tool (defaults to provider name for 3P MCP tools)
  category?: string;
}

// Access control configuration for agents
export interface AgentAccessControl {
  allowedEmails: string[];
  allowedDomains: string[];
}

// API key for agent access
export interface ApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

export interface AgentConfig {
  id: string;
  toolIds: ToolIdentifier[];

  // Consolidated tool context structure
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;

  // Security configuration
  securityConfig?: AgentSecurityConfig;

  // Access control configuration
  accessControl?: AgentAccessControl;

  // Remote access configuration
  remoteAccessEnabled?: boolean;
  remoteAccessDomain?: string;
  remoteAccessPublicKey?: string;

  // Agent metadata
  name?: string;
  systemPrompt?: string;
  shortDescription?: string;
  examplePhrases?: string[]; // Example phrases to show in carousel
  hidden?: boolean; // Whether this agent should be hidden from UI
  picture?: string; // URL or path to agent profile picture
  categories?: string[]; // Array of category tags for the agent
  startDirectory?: string; // Optional starting working directory for tools & terminals
  isDefault?: boolean; // Whether this is a default/system agent
  tags?: string[]; // General purpose tags for the agent
  // Versioning metadata
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

// Helper functions for managing the consolidated structure
export const AgentConfigHelpers = {
  /**
   * Gets tool context (custom description) with fallback to default
   */
  getToolContext(agentConfig: AgentConfig, toolId: string, defaultContext?: string): string {
    const context = agentConfig.toolIdToAgentSpecificToolContext as Record<string, AgentToolContext | undefined>;
    const customDescription = context[toolId]?.customDescription;
    return customDescription || defaultContext || `Use the ${toolId} tool`;
  },

  /**
   * Gets auto-execute setting
   */
  getAutoExecute(agentConfig: AgentConfig, toolId: string): boolean {
    const context = agentConfig.toolIdToAgentSpecificToolContext as Record<string, AgentToolContext | undefined>;
    return context[toolId]?.autoExecute ?? false;
  },

  /**
   * Gets security settings
   */
  getSecuritySettings(agentConfig: AgentConfig, toolId: string): Record<string, any> | undefined {
    const context = agentConfig.toolIdToAgentSpecificToolContext as Record<string, AgentToolContext | undefined>;
    return context[toolId]?.securitySettings;
  },

  /**
   * Gets tool metadata
   */
  getToolMetadata(agentConfig: AgentConfig, toolId: string): AgentTool | undefined {
    const context = agentConfig.toolIdToAgentSpecificToolContext as Record<string, AgentToolContext | undefined>;
    return context[toolId]?.toolMetadata;
  },

  /**
   * Gets fixed input values
   */
  getFixedInputs(agentConfig: AgentConfig, toolId: string): Record<string, any> | undefined {
    const context = agentConfig.toolIdToAgentSpecificToolContext as Record<string, AgentToolContext | undefined>;
    return context[toolId]?.fixedInputs;
  },

  /**
   * Updates tool context in the consolidated structure
   */
  updateToolContext(agentConfig: AgentConfig, toolId: string, updates: Partial<AgentToolContext>): AgentConfig {
    const context = agentConfig.toolIdToAgentSpecificToolContext as Record<string, AgentToolContext | undefined>;
    const currentContext = context[toolId] || {};

    return {
      ...agentConfig,
      toolIdToAgentSpecificToolContext: {
        ...agentConfig.toolIdToAgentSpecificToolContext,
        [toolId]: {
          ...currentContext,
          ...updates,
        },
      },
    };
  },
};

export interface AgentMetadata {
  id: string;
  name: string;
  systemPrompt?: string;
  shortDescription?: string;
  examplePhrases?: string[];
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

// Agent Evaluations Types
export interface EvaluationPrompt {
  id: string;
  prompt: string;
  expectedBehavior: string;
  tags: string[];
}

export interface AgentEvaluation {
  id: string;
  name: string;
  description: string;
  prompts: EvaluationPrompt[];
  createdAt: string;
  updatedAt: string;
}

export interface EvaluationResult {
  id: string;
  evaluationId: string;
  agentVersion: number;
  promptId: string;
  chatId: string;
  status: 'success' | 'failure' | 'pending' | 'timeout';
  executedAt: string;
  completionType?: 'conversation_complete';
  executionTimeMs?: number;
  failureReason?: string;
}

export interface EvaluationSummary {
  evaluationId: string;
  agentVersion: number;
  totalPrompts: number;
  successCount: number;
  failureCount: number;
  pendingCount: number;
  timeoutCount: number;
  successRate: number;
  averageExecutionTimeMs: number;
  executedAt: string;
}
