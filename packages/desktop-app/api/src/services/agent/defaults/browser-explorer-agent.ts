import { AgentConfig, DEFAULT_TERMINAL_PROFILE_IDS } from "@aglit-ai/types";
import { MANAGED_TERMINAL_PROFILE_DEFINITIONS } from "../../profile/defaults";

const SESSION_SANDBOX_PROFILE = MANAGED_TERMINAL_PROFILE_DEFINITIONS.find(
  profile => profile.id === DEFAULT_TERMINAL_PROFILE_IDS.SESSION_SANDBOX
);

const describeDirectory = (value: string): string => {
  switch (value) {
    case '${session}':
      return '${session} (ephemeral session workspace)';
    case '${session_tools}':
      return '${session_tools} (session-specific tool directory)';
    case '${workspace}':
      return '${workspace} (repository workspace)';
    case '${home}':
      return '${home} (user home directory)';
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

// const browserExplorerSecurityContext = SESSION_SANDBOX_PROFILE
//   ? `\n\n## Security Context\n- Terminal profile: Session Sandbox (Podman containerised).\n  - Allowed commands: ${formatCommandList(SESSION_SANDBOX_PROFILE.securitySettings.allowedCommands)}\n  - Read directories: ${formatDirectoryList(SESSION_SANDBOX_PROFILE.securitySettings.allowedReadDirectories)}\n  - Write directories: ${formatDirectoryList(SESSION_SANDBOX_PROFILE.securitySettings.allowedWriteDirectories)}\n- Browser profile: Global access (no domain restrictions enforced by default).\n- Stay within the approved commands and directories; request explicit approval before expanding scope.`
//   : '';

export const BROWSER_EXPLORER: AgentConfig = {
    id: 'browser-explorer',
    name: 'Browser Explorer',
    shortDescription: 'Web browsing, research, and automated interactions',
    examplePhrases: [
        {
            phrase: 'What are the trending stocks today on Marketwatch?',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Play the latest Black Pink song on YouTube.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Get me the trending news articles on Yahoo.',
            safeForAutoLaunch: true
        },
    ],
    securityConfig: {
      terminalProfileId: "terminal-profile-session-sandboxed",
    },
    systemPrompt:
      'You are a web browsing and research specialist. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research using your existing browser profile. You help users interact with any website and gather information from the web efficiently. ***IMPORTANT***: You must try to use as few tools as possible. You must ensure that the user request is completed and fulfilled in as few steps as possible. You can run scripts to help you navigate through sites faster.',
    isDefault: true,
    categories: ['Default'],
    toolIds: [
      // Core system tools (automatically injected)
      // '1p_system_get_system_prompt',
      // '1p_system_submit_evaluation',
      // Available Browser Tools
      '1p_browser_open_browser',
      '1p_browser_navigate',
      '1p_browser_click',
      '1p_browser_browser_type',  // Updated from '1p_browser_browser_type' to '1p_browser_browser_type'
      '1p_browser_close_browser',
      '1p_browser_execute_javascript',
      '1p_browser_snapshot', // Capture complete browser state for user flow recreation
      '1p_browser_list_tabs',
      '1p_browser_open_tab',
      '1p_browser_close_tab',
      '1p_browser_switch_tab',
      '1p_terminal_close_terminal',
      '1p_terminal_open_terminal',
      '1p_terminal_terminal_snapshot',
      '1p_terminal_terminal_type',
      '1p_terminal_view_terminal'
    ],
  }
