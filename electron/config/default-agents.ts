import { ToolName, AgentConfig } from '../../shared/types/agent-types';

const DEFAULT_AGENTS: AgentConfig[] = [
  {
    id: 'executive-assistant-default',
    name: 'Executive Assistant',
    description:
      'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You write professional summaries and emails. You are familiar with markdown rendering for displaying things easily to people',
    model: 'qwen3:4b-instruct',
    toolIds: [
      'google_drive_list',
      'google_drive_read_file',
      'gmail_list_messages',
      'gmail_send_message',
    ],
    contextsByTool: {},
    autoExecuteTools: {
      google_drive_list: true,
      google_drive_read_file: true,
      gmail_list_messages: true,
      gmail_send_message: false, // Email sending requires approval
    },
  },
  {
    id: 'browser-explorer',
    name: 'Browser Explorer',
    description:
      'You are a web browsing and research specialist powered by BrowserMCP. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research using your existing browser profile. You help users interact with any website and gather information from the web efficiently.',
    model: 'qwen3:4b-instruct',
    toolIds: [
      'browse_website',
      'get_interactable_elements',
      'get_page_structure',
      'click_element',
      'type_text',
      'wait_for_element',
      'screenshot',
      'get_network_logs',
      'get_console_logs',
      'get_network_log_details',
      'close_browser_mcp',
    ],
    contextsByTool: {},
    autoExecuteTools: {
      browse_website: true, // Auto-execute website browsing
      get_interactable_elements: true, // Auto-execute element discovery
      get_page_structure: true, // Auto-execute page analysis
      click_element: true, // Auto-execute element clicking
      type_text: true, // Auto-execute text input
      wait_for_element: true, // Auto-execute element waiting
      screenshot: true, // Auto-execute screenshot capture
      get_network_logs: true, // Auto-execute network logging
      get_console_logs: true, // Auto-execute console logging
      get_network_log_details: true, // Auto-execute network log analysis
      close_browser_mcp: true, // Auto-execute session closing
    },
  },
  {
    id: 'agent-builder',
    name: 'Agent Builder',
    description:
      'You are an advanced agent builder specialist with active testing capabilities. Your role is to help users design, improve, and validate AI agents through hands-on analysis and testing. You actively test integrations before recommending them by using execute_tool to validate that tools work correctly with real parameters. You can discover tools using list_tool_names, get detailed schemas with get_tool_details, create new agents with create_agent, update existing agents with update_agent, and generate custom MCP tools with create_tool. You have full browser automation access to learn from network requests, user interactions, and workflows to create sophisticated automation tools. Always validate your recommendations through active testing rather than theoretical analysis.',
    model: 'qwen3:4b-instruct',
    toolIds: [
      // Core system tools
      'get_system_prompt',
      'conversation_complete',
      'conversation_failed',
      'prompt_user',
      // Tool discovery and analysis tools
      'list_tool_names',
      'get_tool_details',
      // Meta tool for active testing
      'execute_tool',
      // Agent management tools
      'create_agent',
      'update_agent',
      // Custom tool generation
      'create_tool',
      // Browser automation tools for learning workflows
      'browse_website',
      'get_interactable_elements',
      'get_page_structure',
      'click_element',
      'type_text',
      'wait_for_element',
      'screenshot',
      'get_network_logs',
      'get_console_logs',
      'get_network_log_details',
      'close_browser_mcp',
    ],
    contextsByTool: {},
    autoExecuteTools: {
      get_system_prompt: true,
      conversation_complete: true,
      conversation_failed: true,
      prompt_user: true,
      list_tool_names: true,
      get_tool_details: true,
      execute_tool: true,
      create_agent: true,
      update_agent: true,
      create_tool: true,
      // Browser tools for active workflow learning
      browse_website: true,
      get_interactable_elements: true,
      get_page_structure: true,
      click_element: true,
      type_text: true,
      wait_for_element: true,
      screenshot: true,
      get_network_logs: true,
      get_console_logs: true,
      get_network_log_details: true,
      close_browser_mcp: true,
    },
  },
];

// This file is now deprecated. Default agents are managed by AgentManagementService.
// Remove this file after migrating all references to use AgentManagementService instead.
function getDefaultAgents(): AgentConfig[] {
  return DEFAULT_AGENTS;
}
