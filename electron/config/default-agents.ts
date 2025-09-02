import { ToolName } from '../../shared/types/agent-types';

interface DefaultAgent {
  id: string;
  name: string;
  description?: string;
  systemPrompt: string;
  model: string;
  toolIds: ToolName[];
  contexts: Partial<Record<ToolName, string>>;
  autoExecuteTools: Partial<Record<ToolName, boolean>>;
}

const DEFAULT_AGENTS: DefaultAgent[] = [
  {
    id: 'executive-assistant-default',
    name: 'Executive Assistant (Google)',
    description:
      'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You are talented at writing and organizing documents.',
    systemPrompt:
      'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You are talented at writing and organizing documents.',
    model: 'qwen3:latest',
    toolIds: [
      'google_calendar_list',
      'google_drive_list',
      'google_gmail_list',
      'google_gmail_send',
      'google_find_contact',
    ],
    contexts: {
      google_calendar_list: 'Schedule meetings and manage calendar events',
      google_drive_list: 'Organize and locate important documents',
      google_gmail_list: 'Help with professional email management and reading',
      google_gmail_send: 'Send professional emails and manage communication',
      google_find_contact: 'Find and manage contacts in Google Workspace',
    },
    autoExecuteTools: {
      google_calendar_list: true,
      google_drive_list: true,
      google_gmail_list: true,
      google_find_contact: true,
      google_gmail_send: false, // Email sending requires approval
    },
  },
];

export function getDefaultAgents(): DefaultAgent[] {
  return DEFAULT_AGENTS;
}
