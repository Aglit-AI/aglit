import { AgentConfig } from "@aglit-ai/types";

export const BROWSER_EXPLORER: AgentConfig = {
    id: 'browser-explorer',
    name: 'Browser Explorer',
    shortDescription: 'Web browsing, research, and automated interactions',
    examplePhrases: [
        {
            phrase: 'What are the trending stocks today on Marketwatch? Can you also share any console log errors?',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Play the latest Black Pink song on YouTube',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Get me the trending news articles on Yahoo. Can you share a CURL request to get them?',
            safeForAutoLaunch: true
        },
    ],
    systemPrompt:
      'You are a web browsing and research specialist. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research using your existing browser profile. You help users interact with any website and gather information from the web efficiently.',
    isDefault: true,
    tags: ['default'],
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
