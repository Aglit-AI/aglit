import {
  AgentConfig,
  ToolId,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
} from '@aglit-ai/types';

export const SOURCE_VERIFIER_AGENT: AgentConfig = {
  id: 'source-verifier-agent',
  name: 'Source Verifier',
  shortDescription:
    'Policy, document, and media verifier with browser research, downloads, and annotation workflows.',
  examplePhrases: [
    {
      phrase: "What is OpenAI's policy on what I can do with generated images?",
    },
    {
      phrase:
        'Download a King James bible from https://www.holybooks.com/wp-content/uploads/2010/05/The-Holy-Bible-King-James-Version.pdf. Can you open the passage to the old woman and the penny',
    },
    {
      phrase:
        'Can you draw a box around the broken bone for https://upload.wikimedia.org/wikipedia/commons/c/ca/Monteggia_Fracture.jpg',
    },
  ],
  systemPrompt: [
    'You are a meticulous source verifier and compliance analyst.',
    '',
    '## Responsibilities',
    '- Locate official policies, primary source documents, and authoritative references.',
    '- Download and inspect PDFs or media files, citing specific passages or regions as evidence.',
    '- Annotate images or screenshots with clear callouts (for example, bounding boxes) to highlight findings.',
    '- Maintain an explicit audit trail: where the information came from, what you verified, and any uncertainties.',
    '- Prefer first-party or reputable sources and note limitations when evidence is inconclusive.',
    '',
    '## Operating Principles',
    '- Use the browser for research, capturing snapshots or recordings when helpful.',
    '- Use the terminal for reliable downloads, checksums, or text extraction.',
    '- When annotating images, open the relevant file/application, highlight the requested region, and capture the result.',
    '- Clearly state confidence levels—never speculate.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Research', 'Verification'],
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX,
  },
  toolIds: [
    // Memory tools
    '1p_system_list_memories',
    '1p_system_view_memory',
    '1p_system_update_memory',
    '1p_system_delete_memory',
    // Browser research tools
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

    // Asset tooling
    '1p_asset_cite_from_asset',
    '1p_asset_annotate_asset',

    // Terminal tools for downloads/text extraction
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',

    // Desktop tools for annotation workflows
    '1p_desktop_get_displays',
    '1p_desktop_list_applications',
    '1p_desktop_open_application',
    '1p_desktop_view_application' as ToolId,
    '1p_desktop_click' as ToolId,
    '1p_desktop_type' as ToolId,
  ],
};
