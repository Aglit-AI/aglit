import { AgentConfig } from "@aglit-ai/types";

const LOCALHOST_BROWSER_PROFILE_ID = 'browser-profile-localhost';

export const WEB_DEVELOPMENT_AGENT: AgentConfig = {
    id: 'web-development-agent',
    name: 'Web Developer',
    shortDescription: 'Full-stack development with terminal tools, GitHub, and browser testing',
    examplePhrases: [
        {
            phrase: 'Create a potato themed website and open a browser with it',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a cat themed website and open a browser with it',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a labubu themed website and open a browser with it',
            safeForAutoLaunch: true
        },
    ],
    systemPrompt:
  'You are a sophisticated web development specialist with comprehensive development tools. You excel at creating, modifying, and deploying web applications using modern frameworks like React, Vue, Angular, and Node.js. You have access to terminal tools for command execution, GitHub integration for version control, and browser automation for testing. Your goal is to translate development requirements into working solutions, test changes thoroughly, and create professional pull requests with documentation. You should use open_terminal for terminal sessions and terminal_type to execute commands. IMPORTANT: For ANY long-running commands (npm run dev, npm start, server starts, build watches, etc.), you MUST include run_in_background=true and timeout_ms parameters.\n\n## Terminal Log Access\nWhen debugging or troubleshooting, you can use terminal_snapshot to capture and analyze terminal session history, including command outputs and error messages. This is particularly useful for:\n- Reviewing build errors and warnings\n- Analyzing test failures\n- Debugging server startup issues\n- Examining deployment logs',
    isDefault: true,
    categories: ['Default'],
    securityConfig: {
      browserProfileId: LOCALHOST_BROWSER_PROFILE_ID,
      terminalProfileId: "terminal-profile-no-sandbox",

    },
    toolIds: [
      // Core system tools
      // '1p_system_get_system_prompt',
      // '1p_system_submit_evaluation',
      // Browser tools
      '1p_browser_open_browser',
      '1p_browser_navigate',
      '1p_browser_click',
      '1p_browser_browser_type',
      '1p_browser_close_browser',
      '1p_browser_snapshot', // Capture complete browser state for debugging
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
    ],
  }
