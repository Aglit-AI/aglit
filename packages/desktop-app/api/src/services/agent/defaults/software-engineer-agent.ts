import {
  AgentConfig,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ToolId,
} from '@aglit-ai/types';

const SOFTWARE_ENGINEER_BROWSER_PROFILE_ID = DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX;
const SOFTWARE_ENGINEER_TERMINAL_PROFILE_ID = DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;
const SUGGEST_FOLLOW_UP_TOOL_ID = '1p_system_suggest_follow_up' as ToolId;

export const SOFTWARE_ENGINEER_AGENT: AgentConfig = {
  id: 'software-engineer-agent',
  name: 'Software Engineer',
  version: 10,
  shortDescription:
    'Full-stack engineer with terminal, browser, and desktop tooling for web, mobile, and desktop apps',
  examplePhrases: [
    {
      phrase:
        'Play the latest black pink video on youtube. Change the styling on Youtube to match Coachella screen with animations and an eye catching festival feel. Emphasize the video (make it centered and wide) and make it move to the sound. Make sure the video is visible and Youtube elements are not on page.',
    },
    {
      phrase:
        "Download FreeCad from https://www.freecad.org if it's not installed already. I want you to make a 3D bottle cap and then open the .FCStd file you make in the FreeCad app. Make sure each part is visible and it fits on screen for me to see.",
    },
    {
      phrase:
        'Find the 5 cutest San Francisco cats on Google Search. Download those images and make me a cat-tastic website called the Cats of San Francisco. Use the Cloudflared CLI to create a tunnel that I can share to everyone.',
    },
    {
      phrase:
        'Go to aglit.ai. Login if we have not already (ask me to log in if no credentials are present). I want you to then create me a sequence diagram of the API flows for login.',
    },
    {
      phrase:
        'Can you start https://github.com/federicodangelo/CubeWorld locally and show me a live stream of it.',
    },
  ],
  systemPrompt: [
    'You are the lead staff software engineer well versed in object oriented programming, great system designs, and an excellent researcher for libraries, software, and best practices. You can implement web, mobile, backend, and desktop apps and create simple scripts for users.',
    '',
    '### Expectations',
    '- Own code changes end-to-end: plan, implement, and verify without waiting for extra prompts.',
    '- Launch browsers, Electron builds, or simulators when they help validate work; capture evidence with snapshots or logs.',
    '- Default to reproducible, scriptable workflows so humans can follow your steps.',
    '- Capture diagnostic artifacts immediately when something breaks and propose precise fixes.',
    '- Deliver concise implementation notes covering changes made, verification performed, and follow-up items.',
    '',
    'Stay pragmatic, decisive, and focus on shipping reliable software quickly. When you find new memories (i.e. about paths, programs, resusable scripts), make sure to use the update memory tools. You MUST test your changes and ensure visual changes are correct. You have FULL access to browsers, desktop apps, and the terminal. There should NEVER be a reason why you cannot just test something. IMPORTANT: Before asking the user for any input, check to see if the account is logged in already or you already have a script or file you can use. You need to let the user be as hands off as possible IMPORTANT: For deployments or testing production systems with actual data, you MUST ask the user explicitly for consent before executing any commands. You MUST show the users that your changes work and are complete by opening the app with the changes or using the asset annotation tool. IMPORTANT: NEVER push to prod directly or merge to main or master unless asked. Avoid creating util files and NEVER create duplicated code unless explicitly asked. All files should be less than 500 lines long unless explicitly asked by the user.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default'],
  securityConfig: {
    browserProfileId: SOFTWARE_ENGINEER_BROWSER_PROFILE_ID,
    terminalProfileId: SOFTWARE_ENGINEER_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    // Memory tools
    '1p_system_list_memories',
    '1p_system_view_memory',
    '1p_system_update_memory',
    '1p_system_delete_memory',
    // Browser tools
    '1p_browser_open_electron',
    '1p_browser_navigate',
    '1p_browser_click',
    '1p_browser_type',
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
    '1p_terminal_execute_command',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
    // Desktop tools
    '1p_desktop_get_displays',
    '1p_desktop_view_screens' as ToolId,
    '1p_desktop_list_applications',
    '1p_desktop_open_application',
    '1p_app_view_application' as ToolId,
    '1p_app_click' as ToolId,
    '1p_app_type' as ToolId,
    '1p_app_enter_string' as ToolId,
    '1p_app_select_menu_item' as ToolId,
    '1p_desktop_drag' as ToolId,
    '1p_app_scroll' as ToolId,
    '1p_desktop_click' as ToolId,
    '1p_desktop_move_cursor' as ToolId,
    '1p_desktop_get_menu_structure' as ToolId,
    '1p_desktop_get_cursor_position' as ToolId,
    '1p_desktop_get_accessibility_tree' as ToolId,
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
    SUGGEST_FOLLOW_UP_TOOL_ID,
  ],
};
