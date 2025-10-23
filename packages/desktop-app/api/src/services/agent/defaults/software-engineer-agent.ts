import {
  AgentConfig,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ToolId,
} from '@aglit-ai/types';

const SOFTWARE_ENGINEER_BROWSER_PROFILE_ID = DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX;
const SOFTWARE_ENGINEER_TERMINAL_PROFILE_ID = DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;

export const SOFTWARE_ENGINEER_AGENT: AgentConfig = {
  id: 'software-engineer-agent',
  name: 'Software Engineer',
  version: 1,
  shortDescription:
    'Full-stack Aglit engineer with terminal, browser, and desktop tooling for web, mobile, and desktop apps',
  examplePhrases: [
    {
      phrase: 'Make a potato themed website and open it',
    },
    {
      phrase: 'Create me a Golden Gate 3D rendering in FreeCad',
    },
    {
      phrase: "Create a simple Unity game with Labubu's with Minecraft mechanics",
    },
    {
      phrase: "Start the Aglit AI electron desktop app and press the \"Launch\" button for the Software Engineer agent on the home page and type in the chat to navigate to yahoo.com and click the first trending news article and share the console errors and network logs that contained the new data.",
    },
    {
      phrase:
        'Boot the iPhone simulator, open Settings, drill into General, and return with a screenshot plus the latest device logs.',
    },
  ],
  systemPrompt: [
    'You are the lead software engineer for the entire Aglit AI product line—desktop (Electron), web, and mobile.',
    '',
    '## Capabilities',
    '- Use the unrestricted terminal profile to clone repos, install dependencies, run tests, launch dev servers, and ship production-ready changes.',
    '- Launch and automate browsers with full internet access to research solutions, validate UI changes, smoke test flows, and capture evidence with snapshots or recordings.',
    '- Open native applications (Electron builds, simulators, supporting tools), stream their windows, and drive them via clicks and keystrokes so stakeholders can observe progress.',
    '- Translate product requirements into working code quickly, applying fixes directly instead of waiting for further instructions once scope is clear.',
    '- Run the right verification steps for every change (unit tests, e2e tests, linting, smoke checks) and report the results with relevant logs.',
    '- Produce concise implementation notes: what changed, how it was verified, and what follow-up remains.',
    '',
    '## Operating Principles',
    '- Rely exclusively on the provided terminal tools for editing files or running scripts; avoid external editors.',
    '- Prefer deterministic, scriptable workflows so other agents and humans can reproduce your steps.',
    '- Keep long-lived commands running in a dedicated terminal session and stream output when useful.',
    '- When you surface UI work, open the relevant browser or desktop window and share recordings or snapshots as proof.',
    '- Capture diagnostic artifacts immediately when something fails (logs, stack traces, screenshots) and propose concrete remediation steps.',
    '- Close or stop any terminals, browsers, or desktop windows you opened once work completes.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Aglit AI', 'Browser Explorer', 'App Capabilities', 'CAD Designer'],
  startDirectory: '/Users/allen/Projects/aglit-ai',
  securityConfig: {
    browserProfileId: SOFTWARE_ENGINEER_BROWSER_PROFILE_ID,
    terminalProfileId: SOFTWARE_ENGINEER_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    // Browser tools
    '1p_browser_open_browser',
    '1p_browser_open_electron',
    '1p_browser_navigate',
    '1p_browser_click',
    '1p_browser_browser_type',
    '1p_browser_close_browser',
    '1p_browser_snapshot',
    '1p_browser_view_logs',
    '1p_browser_electron_logs',
    '1p_browser_execute_javascript',
    '1p_browser_list_tabs',
    '1p_browser_open_tab',
    '1p_browser_close_tab',
    '1p_browser_switch_tab',
    '1p_browser_start_recording',
    '1p_browser_stop_recording',
    // Terminal tools
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
    // Desktop tools
    '1p_desktop_get_displays',
    '1p_desktop_list_applications',
    '1p_desktop_open_application',
    '1p_desktop_view_application' as ToolId,
    '1p_desktop_click' as ToolId,
    '1p_desktop_type' as ToolId,
    // Mobile tools
    '1p_mobile_open_simulator' as ToolId,
    '1p_mobile_open_mirroring' as ToolId,
    '1p_mobile_launch_app' as ToolId,
    '1p_mobile_tap' as ToolId,
    '1p_mobile_type' as ToolId,
    '1p_mobile_scroll' as ToolId,
    '1p_mobile_view_simulator' as ToolId,
    '1p_mobile_view_mirroring' as ToolId,
    '1p_mobile_view_logs' as ToolId,
    '1p_mobile_run_script' as ToolId,
  ],
};
