
import { ExtendedJSONSchema } from './api';
import type { AgentSecurityConfig } from './vm-types';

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

// Legacy security configuration for agents (deprecated - use AgentSecurityConfig from vm-types)
export interface LegacyAgentSecurityConfig {
  browserProfileId?: string; // Optional - defaults to system default
  terminalProfileId?: string; // Optional - defaults to system default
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
  toolIds: string[];

  // Consolidated tool context structure
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;

  // Security configuration (import AgentSecurityConfig from vm-types for new VM-based security)
  securityConfig?: LegacyAgentSecurityConfig;

  // VM-based security configuration (new approach with real-machine vs virtual-machine modes)
  vmSecurityConfig?: AgentSecurityConfig; // Imported from vm-types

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
  model?: string;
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
    const customDescription = agentConfig.toolIdToAgentSpecificToolContext[toolId]?.customDescription;
    return customDescription || defaultContext || `Use the ${toolId} tool`;
  },

  /**
   * Gets auto-execute setting
   */
  getAutoExecute(agentConfig: AgentConfig, toolId: string): boolean {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.autoExecute ?? false;
  },

  /**
   * Gets security settings
   */
  getSecuritySettings(agentConfig: AgentConfig, toolId: string): Record<string, any> | undefined {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.securitySettings;
  },

  /**
   * Gets tool metadata
   */
  getToolMetadata(agentConfig: AgentConfig, toolId: string): AgentTool | undefined {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.toolMetadata;
  },

  /**
   * Gets fixed input values
   */
  getFixedInputs(agentConfig: AgentConfig, toolId: string): Record<string, any> | undefined {
    return agentConfig.toolIdToAgentSpecificToolContext[toolId]?.fixedInputs;
  },

  /**
   * Updates tool context in the consolidated structure
   */
  updateToolContext(agentConfig: AgentConfig, toolId: string, updates: Partial<AgentToolContext>): AgentConfig {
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
  systemPrompt?: string;
  shortDescription?: string;
  examplePhrases?: string[];
  model?: string;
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
