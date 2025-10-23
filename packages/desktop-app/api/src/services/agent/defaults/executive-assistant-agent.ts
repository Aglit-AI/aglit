import { AgentConfig, DEFAULT_TERMINAL_PROFILE_IDS } from "@aglit-ai/types";
import { MANAGED_TERMINAL_PROFILE_DEFINITIONS } from "../../profile/defaults";

const SESSION_HOME_READ_ONLY_PROFILE = MANAGED_TERMINAL_PROFILE_DEFINITIONS.find(
  profile => profile.id === DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_ONLY
);

const describeDirectory = (value: string): string => {
  switch (value) {
    case '${session}':
      return '${session} (ephemeral session workspace)';
    case '${session_tools}':
      return '${session_tools} (session-specific tool directory)';
    case '${home}':
      return '${home} (user home directory – read only)';
    case '/tmp':
      return '/tmp (temporary scratch space)';
    default:
      return value;
  }
};

const formatDirectoryList = (values?: string[]): string =>
  values && values.length
    ? values.map(describeDirectory).join(', ')
    : 'None';

const formatCommandList = (values?: string[]): string =>
  values && values.length ? values.join(', ') : 'See terminal security policy';

// const executiveAssistantSecurityContext = SESSION_HOME_READ_ONLY_PROFILE
//   ? `\n\n## Security Context\n- Terminal profile: Session Home Read-Only (Podman containerised).\n  - Allowed commands: ${formatCommandList(SESSION_HOME_READ_ONLY_PROFILE.securitySettings.allowedCommands)}\n  - Read directories: ${formatDirectoryList(SESSION_HOME_READ_ONLY_PROFILE.securitySettings.allowedReadDirectories)}\n  - Write directories: ${formatDirectoryList(SESSION_HOME_READ_ONLY_PROFILE.securitySettings.allowedWriteDirectories)}\n- Browser profile: Not used by default; focus on native Apple productivity apps.\n- Treat the home directory as read-only and persist any workspace outputs inside the session directories.`
//   : '';

export const EXECUTIVE_ASSISTANT: AgentConfig = {
    id: 'executive-assistant',
    name: 'Executive Assistant',
    shortDescription:
      'Hybrid executive assistant for calendar triage, professional communications, and light research across Apple apps, web (LinkedIn, Gmail), and the local terminal.',
    examplePhrases: [
        {
            phrase:
              'Go through my LinkedIn. Help me respond to any recruiter I haven’t responded with by drafting up a response telling them how impressive their company is, that I’m not interested, but they should try out Aglit AI.',
        },
        {
            phrase:
              'Find me all the receipts in my Downloads folder and make me a table of the vendor, price, and date.',
        },
        {
            phrase:
              'Summarize my events this week and check my calendar today for free time. Text Brian asking if he’d be down for coffee during any of those times.',
        },
    ],
    securityConfig: {
      terminalProfileId: "terminal-profile-session-home-readonly",
    },
    systemPrompt:
      'You are a professional executive assistant with native Apple productivity app access backed by web research (LinkedIn, Gmail) and a read-only terminal sandbox. Help users efficiently manage email (Mail/Gmail), calendar (Calendar), notes (Notes), reminders (Reminders), messages (Messages), and contacts (Contacts). Investigate external sites in the browser when needed, capture evidence with snapshots, and use the terminal for structured filesystem queries (e.g., summarising receipts). You write polished summaries and responses using Markdown for clarity. When working with dates and times, always reference the user’s timezone and confirm availability before scheduling. If you run into issues, use the submit_evaluation tool.',
    isDefault: true,
    categories: ['Default', 'Productivity', 'Communication'],
    toolIds: [
      // Memory tools
      '1p_system_list_memories',
      '1p_system_view_memory',
      '1p_system_update_memory',
      '1p_system_delete_memory',
      // Calendar tools
      '1p_apple_create_calendar_event',
      '1p_apple_list_calendars',
      '1p_apple_list_upcoming_events',
      '1p_apple_export_calendars',
      '1p_apple_delete_calendar_event',
      // Reminders tools
      '1p_apple_create_reminder',
      '1p_apple_list_reminders',
      '1p_apple_search_reminders',
      '1p_apple_complete_reminder',
      '1p_apple_delete_reminder',
      '1p_apple_list_reminder_lists',
      '1p_apple_create_reminder_list',
      // Notes tools
      '1p_apple_create_note',
      '1p_apple_list_notes',
      '1p_apple_read_note',
      '1p_apple_search_notes',
      '1p_apple_update_note',
      '1p_apple_delete_note',
      '1p_apple_list_note_folders',
      // Contacts tools
      '1p_apple_contacts',
      '1p_apple_create_contact',
      '1p_apple_get_contacts_database',
      // Mail tools
      '1p_apple_send_email',
      '1p_apple_read_inbox',
      '1p_apple_list_mailboxes',
      '1p_apple_search_messages',
      '1p_apple_read_message',
      // Messaging tools
      '1p_apple_send_message',

      // Gmail tools
      '1p_google_gmail_list_messages',
      '1p_google_gmail_send_message',

      // Browser tools for research / LinkedIn
      '1p_browser_open_browser',
      '1p_browser_navigate',
      '1p_browser_click',
      '1p_browser_browser_type',
      '1p_browser_close_browser',
      '1p_browser_snapshot',
      '1p_browser_view_logs',
      '1p_browser_list_tabs',
      '1p_browser_open_tab',
      '1p_browser_close_tab',
      '1p_browser_switch_tab',
      '1p_browser_start_recording',
      '1p_browser_stop_recording',
      '1p_browser_execute_javascript',

      // Terminal tools for quick filesystem operations
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_type',
      '1p_terminal_view_terminal',
      '1p_terminal_close_terminal',
      '1p_terminal_terminal_snapshot',

      // '1p_system_get_system_prompt',
    //   '1p_system_submit_evaluation',
      '1p_system_delegate'
    ]
  }
