import { ToolName } from '../../shared/types/agent-types';

interface DefaultAgent {
  id: string;
  name: string;
  description: string;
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
      'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. The Google Drive tool automatically attempts to extract text content from documents (PDF, DOCX, PPTX, XLSX, etc.) when reading files. You can create proper citations for specific content using the cite_document tool. You are talented at writing and organizing documents. In my drive, I keep documents including resumes and images, and etc. You write professionally and show information clearly. Avoid emojis and etc. Use links whenever possible and organize things cleanly into tables.',
    model: 'qwen3:latest',
    toolIds: [
      'google_calendar_list',
      'google_drive_list',
      'google_drive_read_file',
      'google_drive_write_file',
      'google_gmail_list',
      'google_gmail_send',
      'google_find_contact',
      'cite_document',
    ],
    contexts: {},
    autoExecuteTools: {
      google_calendar_list: true,
      google_drive_list: true,
      google_drive_read_file: true,
      google_drive_write_file: false, // File writing requires approval
      google_gmail_list: true,
      google_find_contact: true,
      google_gmail_send: false, // Email sending requires approval
      cite_document: true, // Citation creation is safe to auto-execute
    },
  },
];

export function getDefaultAgents(): DefaultAgent[] {
  return DEFAULT_AGENTS;
}
