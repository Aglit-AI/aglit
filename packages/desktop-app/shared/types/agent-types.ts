// Strongly typed tool names - add new tools here as they're registered
export type ToolName =
  // Google Workspace tools
  | 'google_calendar_list'
  | 'google_drive_list'
  | 'google_drive_read_file'
  | 'google_drive_write_file'
  | 'gmail_list_messages'
  | 'gmail_send_message'
  | 'google_gmail_list'
  | 'google_gmail_send'
  | 'google_find_contact'
  // System tools
  | 'get_system_prompt'
  | 'conversation_complete'
  | 'cite_document'
  // Agent Builder tools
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
  // Browser control tools (legacy)
  | 'navigate_to_url'
  | 'click_element'
  | 'fill_input'
  | 'get_text_content'
  | 'get_page_title'
  | 'get_page_url'
  | 'take_screenshot'
  | 'close_browser_session'
  | 'close_all_browser_sessions'
  // BrowserMCP tools
  | 'browse_website'
  | 'close_browser_mcp'
  // Enhanced Browser tools
  | 'find_element_by_description'
  | 'click_element'
  | 'type_text'
  | 'wait_for_element'
  | 'screenshot'
  | 'execute_javascript'
  | 'get_console_logs'
  | 'search_network_logs'
  | 'get_network_log_details'
  | 'get_accessibility_tree'
  // New Comprehensive Browser tools
  | 'get_page_elements'
  | 'input_text'
  | 'scroll_page'
  | 'extract_page_content'
  | 'start_record'
  | 'end_record'
  // Anthropic tools
  | 'claude_code'
  // Terminal tools
  | 'open_terminal'
  | 'terminal_type'
  | 'view_terminal'
  | 'close_terminal'
  | 'terminal_snapshot'
  // GitHub tools
  | 'github_operations'
  | 'github_create_pr_with_media'
  // Codex tools
  | 'codex_execute'
  | 'codex_agent_select'
  | 'codex_config';

import { ExtendedJSONSchema } from './api';

export interface AgentTool {
  id: string;
  name: string;
  description: string;
  providerId?: string;
  category?: string;
  tags?: string[];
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
}

// Security configuration for agents
export interface AgentSecurityConfig {
  browserProfileId?: string; // Optional - defaults to system default
  terminalProfileId?: string; // Optional - defaults to system default
}

export interface AgentConfig {
  id: string;
  toolIds: ToolName[];

  // Consolidated tool context structure
  toolIdToAgentSpecificToolContext: Partial<Record<ToolName, AgentToolContext>>;

  // Security configuration
  securityConfig?: AgentSecurityConfig;

  // Agent metadata
  name?: string;
  systemPrompt?: string;
  shortDescription?: string;
  examplePhrases?: string[]; // Example phrases to show in carousel
  hidden?: boolean; // Whether this agent should be hidden from UI
  picture?: string; // URL or path to agent profile picture
  categories?: string[]; // Array of category tags for the agent
  startDirectory?: string; // Optional starting working directory for agent workflows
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
  getToolContext(agentConfig: AgentConfig, toolId: ToolName, defaultContext?: string): string {
    const customDescription = agentConfig.toolIdToAgentSpecificToolContext[toolId]?.customDescription;
    return customDescription || defaultContext || `Use the ${toolId} tool`;
  },

  /**
   * Gets auto-execute setting
   */
  getAutoExecute(agentConfig: AgentConfig, toolId: ToolName): boolean {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.autoExecute ?? false;
  },

  /**
   * Gets security settings
   */
  getSecuritySettings(agentConfig: AgentConfig, toolId: ToolName): Record<string, any> | undefined {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.securitySettings;
  },

  /**
   * Gets tool metadata
   */
  getToolMetadata(agentConfig: AgentConfig, toolId: ToolName): AgentTool | undefined {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.toolMetadata;
  },

  /**
   * Gets fixed input values
   */
  getFixedInputs(agentConfig: AgentConfig, toolId: ToolName): Record<string, any> | undefined {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.fixedInputs;
  },

  /**
   * Updates tool context in the consolidated structure
   */
  updateToolContext(agentConfig: AgentConfig, toolId: ToolName, updates: Partial<AgentToolContext>): AgentConfig {
    const currentContext = agentConfig.toolIdToAgentSpecificToolContext[toolId] || {};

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
  description?: string;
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
  toolIdToAgentSpecificToolContext: Partial<Record<ToolName, AgentToolContext>>;

  total: number;
  agentId: string;
}

export interface AgentContextsResponse {
  // Consolidated tool context structure
  toolIdToAgentSpecificToolContext: Partial<Record<ToolName, AgentToolContext>>;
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
