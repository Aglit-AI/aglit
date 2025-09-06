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
      'analyze_context',
      'cite_document',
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
      analyze_context: true, // Context analysis is safe to auto-execute
      cite_document: true, // Citation creation is safe to auto-execute
    },
  },
];

export function getDefaultAgents(): AgentConfig[] {
  return DEFAULT_AGENTS;
}
