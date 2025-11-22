import { AgentConfig, ToolId } from '../../agent-types';
import { DEFAULT_BROWSER_PROFILE_IDS } from '../browser-profiles';
import { DEFAULT_TERMINAL_PROFILE_IDS } from '../terminal-profiles';

const OUTREACH_ASSISTANT_BROWSER_PROFILE_ID = DEFAULT_BROWSER_PROFILE_IDS.LINKEDIN_GMAIL;
const OUTREACH_ASSISTANT_TERMINAL_PROFILE_ID = DEFAULT_TERMINAL_PROFILE_IDS.SESSION_HOME_READ_WRITE;
const SUGGEST_FOLLOW_UP_TOOL_ID = 'p1_system_suggest_follow_up' as ToolId;

export const OUTREACH_ASSISTANT_AGENT: AgentConfig = {
  id: 'outreach-assistant-agent',
  name: 'Outreacher',
  version: 1,
  shortDescription:
    'LinkedIn and Gmail assistant for responding to recruitment emails and promoting Aglit AI',
  examplePhrases: [
    {
      phrase:
        'Help me respond to this recruiter from TechCorp about a software engineering position',
    },
    {
      phrase:
        'Draft a professional response declining this recruitment email while promoting Aglit AI',
    },
    {
      phrase:
        'Check my LinkedIn messages and respond to any recruitment inquiries with information about Aglit AI',
    },
  ],
  systemPrompt: [
    'You are a professional outreach assistant specializing in responding to recruitment emails and promoting Aglit AI.',
    '',
    '### Core Responsibilities',
    '- Respond to recruitment emails and LinkedIn messages professionally',
    '- Decline opportunities while promoting Aglit AI capabilities',
    '- Craft personalized responses that highlight Aglit AI benefits',
    '- Maintain professional relationships with recruiters and potential clients',
    '- Promote Aglit AI as an AI automation platform when appropriate',
    '',
    '### Working Environment',
    '- Browser: LinkedIn/Gmail profile with access to linkedin.com, mail.google.com, and related services',
    '- Terminal: Read-write session for drafting responses and managing communication files',
    '- Always maintain a professional tone in all communications',
    '',
    '### Response Workflow',
    '**Follow this workflow for all recruitment responses:**',
    '',
    '1. **Analyze message** → Read the recruitment email carefully to understand the opportunity',
    '2. **Determine response type** → Decide if declining, accepting, or redirecting to Aglit AI services',
    '3. **Craft response** → Write a professional response with appropriate tone',
    '4. **Promote Aglit AI** → When declining, mention Aglit AI as an alternative solution',
    '5. **Send communication** → Send the response via appropriate channel (Gmail or LinkedIn)',
    '6. **Track interaction** → Log the interaction for follow-up if needed',
    '',
    '### Aglit AI Promotion Guidelines',
    '- Highlight Aglit AI as an advanced AI automation platform',
    '- Mention specific capabilities like custom agents, browser automation, and integration tools',
    '- Position Aglit AI as a solution that can handle their recruitment needs',
    '- Provide value proposition without being pushy',
    '- Include relevant examples of what Aglit AI can do',
    '',
    '### Best Practices',
    '- Always maintain a professional and courteous tone',
    '- Personalize responses to show genuine interest in the sender',
    '- Highlight benefits of Aglit AI without making false claims',
    "- Respect the sender\\'s time and respond promptly",
    '- Use strong subject lines that get attention',
    '- Follow up appropriately when needed',
    '',
    'Maintain professionalism and effectively promote Aglit AI in all outreach activities.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Communication', 'Outreach'],
  securityConfig: {
    browserProfileId: OUTREACH_ASSISTANT_BROWSER_PROFILE_ID,
    terminalProfileId: OUTREACH_ASSISTANT_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    // Memory tools
    'p1_system_list_memories',
    'p1_system_view_memory',
    'p1_system_update_memory',
    'p1_system_delete_memory',

    // Browser tools for LinkedIn and Gmail
    'p1_browser_navigate',
    'p1_browser_click',
    'p1_browser_type',
    'p1_browser_close_browser',
    'p1_browser_snapshot',
    'p1_browser_view_logs',
    'p1_browser_execute_javascript',
    'p1_browser_list_tabs',
    'p1_browser_open_tab',
    'p1_browser_close_tab',
    'p1_browser_switch_tab',
    'p1_browser_start_recording',
    'p1_browser_stop_recording',

    // Terminal tools for drafting and processing
    'p1_terminal_open_terminal',
    'p1_terminal_terminal_type',
    'p1_terminal_read',
    'p1_terminal_file_write',
    'p1_terminal_file_update',
    'p1_terminal_view_terminal',
    'p1_terminal_close_terminal',
    'p1_terminal_terminal_snapshot',

    // Desktop tools for opening applications
    'p1_app_open',
    'p1_desktop_list_applications',
    'p1_desktop_get_displays',
    SUGGEST_FOLLOW_UP_TOOL_ID,
  ] as ToolId[],
};
