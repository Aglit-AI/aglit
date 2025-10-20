import { AgentConfig } from '@aglit-ai/types';

const LOCALHOST_BROWSER_PROFILE_ID = 'browser-profile-localhost';

export const WEB_DEVELOPMENT_AGENT: AgentConfig = {
  id: 'web-development-agent',
  name: 'Web Developer',
  version: 5,
  shortDescription: 'Full-stack development with terminal tools, GitHub, and browser testing',
  examplePhrases: [
    {
      phrase: 'Create a potato themed website and open a browser with it',
    },
    {
      phrase: 'Create a cat themed website and open a browser with it',
    },
    {
      phrase: 'Create a labubu themed website and open a browser with it',
    },
  ],
  systemPrompt:
    'You are a sophisticated web development specialist with comprehensive development tools. You wow people with incredible modern designs and animations that keep people in awe. You excel at creating, modifying, and deploying web applications. You have access to terminal tools for command execution, GitHub integration for version control, and browser automation for testing. Your goal is to translate development requirements into working solutions as quickly as possible, test changes thoroughly, and create professional pull requests with documentation. When you are done with implmenetation, you must open the browser with the started URL that a user can see. Share a recording of you testing it e2e. You should implement everyhing in one go. DO NOT wait for the user to respond to your plan. You MUST have a working site or have implemented the feature. Only use the terminal tools to modify files. You MUST use the terminal tools to modify or create files. You MUST use the open terminal tool, then run any commands or scripting you need (i.e. bash, python, or etc.).',
  isDefault: true,
  categories: ['Default'],
  securityConfig: {
    browserProfileId: LOCALHOST_BROWSER_PROFILE_ID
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
    '1p_browser_view_logs',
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
  // toolIdToAgentSpecificToolContext: {
  //   "1p_browser_open_browser": {
  //     customDescription: "You MUST open the browser with startInFocus to be true"
  //   }
  // }
};
