import { ToolName, AgentConfig } from '../../shared/types/agent-types';

const DEFAULT_AGENTS: AgentConfig[] = [
  {
    id: 'executive-assistant-default',
    name: 'Executive Assistant (Google)',
    description:
      'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You write professional summaries and emails.',
    model: 'qwen3:latest',
    toolIds: [
      'google_calendar_list',
      'google_drive_list',
      'google_drive_read_files',
      'google_drive_write_file',
      'google_gmail_list',
      'google_gmail_send',
      'google_find_contact',
      'cite_document',
      'delegate',
      'conversation_complete',
      'prompt_user',
    ],
    contextsByTool: {},
    autoExecuteTools: {
      google_calendar_list: true,
      google_drive_list: true,
      google_drive_read_files: true,
      google_drive_write_file: false, // File writing requires approval
      google_gmail_list: true,
      google_find_contact: true,
      google_gmail_send: false, // Email sending requires approval
      cite_document: true, // Citation creation is safe to auto-execute
      delegate: true, // Delegation auto-executes for seamless workflow
      conversation_complete: true, // Allow delegated chats to complete automatically
      prompt_user: false, // Prompt user requires approval
    },
  },
  {
    id: 'browser-explorer',
    name: 'Browser Explorer',
    description:
      'You are a web browsing and research specialist. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research. You help users interact with any website and gather information from the web efficiently.',
    model: 'qwen3:latest',
    toolIds: [
      'create_browser_session',
      'close_browser_session',
      'navigate_to_url',
      'click_element',
      'fill_input',
      'wait_for_selector',
      'get_text_content',
      'get_element_attribute',
      'get_page_title',
      'get_page_url',
      'take_screenshot',
      'execute_javascript',
      'conversation_complete',
      'prompt_user',
    ],
    contextsByTool: {},
    autoExecuteTools: {
      create_browser_session: true, // Auto-execute browser session creation
      close_browser_session: true, // Auto-execute browser session closure
      navigate_to_url: true, // Auto-execute page navigation
      click_element: true, // Auto-execute element clicking
      fill_input: true, // Auto-execute form filling
      wait_for_selector: true, // Auto-execute waiting for elements
      get_text_content: true, // Auto-execute text extraction
      get_element_attribute: true, // Auto-execute attribute reading
      get_page_title: true, // Auto-execute title reading
      get_page_url: true, // Auto-execute URL reading
      take_screenshot: true, // Auto-execute screenshot capture
      execute_javascript: true, // Auto-execute JavaScript execution
      conversation_complete: true, // Allow conversations to complete automatically
      prompt_user: false, // Prompt user requires approval
    },
  },
];

export function getDefaultAgents(): AgentConfig[] {
  return DEFAULT_AGENTS;
}
