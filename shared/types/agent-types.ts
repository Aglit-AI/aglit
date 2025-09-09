// Strongly typed tool names - add new tools here as they're registered
export type ToolName =
  // Google Workspace tools
  | 'google_calendar_list'
  | 'google_drive_list'
  | 'google_drive_read_files'
  | 'google_drive_write_file'
  | 'google_gmail_list'
  | 'google_gmail_send'
  | 'google_find_contact'
  // System tools
  | 'conversation_complete'
  | 'prompt_user'
  | 'cite_document'
  | 'search_conversation'
  | 'delegate'
  // Browser control tools
  | 'create_browser_session'
  | 'close_browser_session'
  | 'navigate_to_url'
  | 'click_element'
  | 'fill_input'
  | 'wait_for_selector'
  | 'get_text_content'
  | 'get_element_attribute'
  | 'get_page_title'
  | 'get_page_url'
  | 'take_screenshot'
  | 'execute_javascript';

export interface AgentConfig {
  id: string;
  toolIds: ToolName[];
  contextsByTool: Partial<Record<ToolName, string>>;
  autoExecuteTools: Partial<Record<ToolName, boolean>>;
  // Agent metadata
  name?: string;
  description?: string;
  model?: string;
}

export interface AgentMetadata {
  id: string;
  name: string;
  description?: string;
  model?: string;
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
  contexts: Record<string, string>;
  autoExecuteTools: Partial<Record<ToolName, boolean>>;
  total: number;
  agentId: string;
}

export interface AgentContextsResponse {
  contexts: Partial<Record<ToolName, string>>;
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
