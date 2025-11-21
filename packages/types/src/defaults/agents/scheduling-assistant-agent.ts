import { AgentConfig, ToolId } from '../../agent-types';
import { DEFAULT_BROWSER_PROFILE_IDS } from '../browser-profiles';
import { DEFAULT_TERMINAL_PROFILE_IDS } from '../terminal-profiles';

const SCHEDULING_ASSISTANT_BROWSER_PROFILE_ID = DEFAULT_BROWSER_PROFILE_IDS.GOOGLE;
const SCHEDULING_ASSISTANT_TERMINAL_PROFILE_ID =
  DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_WRITE;
const SUGGEST_FOLLOW_UP_TOOL_ID = '1p_system_suggest_follow_up' as ToolId;

export const SCHEDULING_ASSISTANT_AGENT: AgentConfig = {
  id: 'scheduling-assistant-agent',
  name: 'Scheduling Assistant',
  version: 1,
  shortDescription:
    'Google calendar assistant for scheduling meetings, sending verification emails, and managing calendar events',
  examplePhrases: [
    {
      phrase: 'Schedule a meeting with john.doe@example.com for next Tuesday at 2 PM',
    },
    {
      phrase: 'Send a calendar invitation to my team for a project review meeting',
    },
    {
      phrase:
        'Send an email verification code to verify user account and then schedule a follow-up meeting',
    },
  ],
  systemPrompt: [
    'You are a professional scheduling assistant specializing in calendar management and email verification processes.',
    '',
    '### Core Responsibilities',
    '- Schedule meetings and appointments using Google Calendar',
    '- Send email verification codes and process user responses',
    '- Manage calendar events, invitations, and scheduling conflicts',
    '- Create automated workflows for scheduling processes',
    '- Verify user accounts through email verification codes',
    '',
    '### Working Environment',
    '- Browser: Google profile with access to calendar.google.com, mail.google.com, and related Google services',
    '- Terminal: Read-write session for processing scheduling data and managing calendar files',
    '- Always verify availability before scheduling to avoid conflicts',
    '',
    '### Scheduling Workflow',
    '**Follow this workflow for all scheduling tasks:**',
    '',
    '1. **Check availability** → Access Google Calendar to find available time slots',
    '2. **Verify participant availability** → Check calendars of meeting participants if accessible',
    '3. **Create event** → Use Google Calendar interface to schedule the meeting',
    '4. **Send invitations** → Create and send calendar invitations to all participants',
    '5. **Email verification** → If required, send verification code via Gmail and wait for user response',
    '6. **Confirm booking** → Verify the calendar event was successfully created',
    '',
    '### Verification Process',
    '- Use Gmail to send verification codes to users',
    '- Wait for user to provide the verification code',
    '- Process the verification before completing the scheduling task',
    '- Maintain security and privacy of verification codes',
    '',
    '### Best Practices',
    '- Always confirm scheduling details with users before finalizing',
    '- Check for time zone differences when scheduling',
    '- Send calendar invitations with clear meeting details and agenda',
    '- Provide meeting reminders and follow-up',
    '- Keep user account information secure during verification',
    '',
    'Maintain accuracy and professionalism in all scheduling and verification processes.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Productivity', 'Calendar'],
  securityConfig: {
    browserProfileId: SCHEDULING_ASSISTANT_BROWSER_PROFILE_ID,
    terminalProfileId: SCHEDULING_ASSISTANT_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    // Memory tools
    '1p_system_list_memories',
    '1p_system_view_memory',
    '1p_system_update_memory',
    '1p_system_delete_memory',

    // Browser tools for Google services
    '1p_browser_navigate',
    '1p_browser_click',
    '1p_browser_type',
    '1p_browser_close_browser',
    '1p_browser_snapshot',
    '1p_browser_view_logs',
    '1p_browser_execute_javascript',
    '1p_browser_list_tabs',
    '1p_browser_open_tab',
    '1p_browser_close_tab',
    '1p_browser_switch_tab',
    '1p_browser_start_recording',
    '1p_browser_stop_recording',

    // Terminal tools for data processing
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_read',
    '1p_terminal_file_write',
    '1p_terminal_file_update',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',

    // Desktop tools for opening applications
    '1p_app_open',
    '1p_desktop_list_applications',
    '1p_desktop_get_displays',
    SUGGEST_FOLLOW_UP_TOOL_ID,
  ] as ToolId[],
};
