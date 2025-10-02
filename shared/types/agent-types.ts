import type {
  AgentTool as BaseAgentTool,
  AgentToolContext as BaseAgentToolContext,
  AgentConfig as BaseAgentConfig,
  AgentMetadata as BaseAgentMetadata,
  AgentToolsResponse as BaseAgentToolsResponse,
  AgentContextsResponse as BaseAgentContextsResponse,
  AgentToolsListResponse as BaseAgentToolsListResponse,
  AgentVersion as BaseAgentVersion,
  AgentVersionHistory as BaseAgentVersionHistory,
  AgentVersionDelta as BaseAgentVersionDelta,
  AgentEvaluation as BaseAgentEvaluation,
} from '@aglit-ai/types';
import { AgentConfigHelpers as BaseAgentConfigHelpers } from '@aglit-ai/types';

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

export type AgentTool = BaseAgentTool;
export type AgentToolContext = BaseAgentToolContext;
export type AgentConfig = BaseAgentConfig;
export type AgentMetadata = BaseAgentMetadata;
export type AgentToolsResponse = BaseAgentToolsResponse;
export type AgentContextsResponse = BaseAgentContextsResponse;
export type AgentToolsListResponse = BaseAgentToolsListResponse;
export type AgentVersion = BaseAgentVersion;
export type AgentVersionHistory = BaseAgentVersionHistory;
export type AgentVersionDelta = BaseAgentVersionDelta;
export type AgentEvaluation = BaseAgentEvaluation;

export const AgentConfigHelpers = BaseAgentConfigHelpers;
