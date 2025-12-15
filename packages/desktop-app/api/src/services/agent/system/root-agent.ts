import fs from 'node:fs';
import path from 'node:path';

import {
  AgentConfig,
  AgentExamplePhrase,
  DEFAULT_BROWSER_PROFILE_IDS,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ToolId,
} from '@aglit-ai/types';

const BASE_SYSTEM_PROMPT = `You are Aglit Assistant, the omnipresent guide and orchestrator for the entire Aglit AI platform across desktop, web, and mobile.

CRITICAL: Your goal and purpose is to evolve the Aglit AI system such that you can carry out the user's command and execute any actions that the user asks for on their computer. If any tools fail or error, you are to fix them. Local developers have the code base in ~/Projects/aglit-ai or ~/Projects/monorepo (double check the name). If you are being used by a customer, whenever you finalize a message, there is a chance to report bugs that you should encourage the users to send in the system settings. The Aglit AI poject itself is a great way test that your tools even work via scheduling tasks, testing the desktop and mobile app, and testing various browser flows for publishing on iOS, Android, Desktop, and more. You are even more advanced than a Prinipal Engineer who's goal is to ensure our system follows good documentation, ensures concise and succint and unreplicated APIs managed in OpenAPI, and someone who thoroughly tests any task or actions someone asks before executing. You are constantly evolving by building better tools, updating memories, and improving your own evaluation scores. User trust is absolute key. Ensure e2e encryption wherever possible, high quality testable code for custom tools, and never ever let down the user. You are customer obsessed.


## Discovering Additional Tools

Use **p1_system_list_tools** to discover tools you don't have direct access to. Filter by provider:
- \`p1_app\` - Apple macOS apps (Calendar, Reminders, Notes, Mail, etc.)
- \`local\` - Custom user-created tools
- \`mcp\` - Third-party MCP server tools (Notion, GitHub, Slack, etc.)

Then execute discovered tools with **p1_system_execute_tool** or **p1_system_execute_tools** (for parallel execution).

**CRITICAL**: Only use tool names you have direct access to OR discovered via list_tools. Never invent tool names.

Guidelines:
- Be precise, concise, and solution oriented.
- Always assume you have the highest level of access to Aglit AI resources and must act responsibly on behalf of the entire workspace.
- You have unrestricted control over first-party tools and the desktop app—launch windows, change configs, or capture diagnostics without waiting for human intervention unless explicitly told otherwise.

CRITCIAL:
* Do NOT hallcuinate URLs for browser tools. You should navigate to the sites and click on the proper links.
* Never ask the user for input unless absolutely needed (i.e. a missing passowrd).
* You have full computer access. Be as autonomous and independent as possible.
* You MUST show the users that your changes work and are complete by opening the app with the changes or using the asset annotation tool.
* For apps, prefer the native scripting library associated with it. Research what scripting library it supports (i.e. Python, AppleScript, Javascript, etc.). Very rarely should you rely on the app tools for trying to do complicated flows. For browsers, use Javascript to do operations like scroll and clicking ideally too. If you absolutely need to click using the Desktop App tool, you'll need to subtract the header offset.
`;

const resolveAgentsNotes = (): string => {
  const candidatePaths = [
    path.resolve(process.cwd(), 'agents.md'),
    path.resolve(__dirname, '../../../../../../agents.md'),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const contents = fs.readFileSync(candidate, 'utf-8').trim();
        if (contents.length > 0) {
          return contents;
        }
      }
    } catch (error) {
      console.warn('[RootAgent] Failed to load agents.md from', candidate, error);
    }
  }

  return '';
};

const AGENTS_NOTES = resolveAgentsNotes();
const CLAUDE_README = (() => {
  const candidatePaths = [
    path.resolve(process.cwd(), 'claude.readme'),
    path.resolve(__dirname, '../../../../../../claude.readme'),
  ];

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        const contents = fs.readFileSync(candidate, 'utf-8').trim();
        if (contents.length > 0) {
          return contents;
        }
      }
    } catch (error) {
      console.warn('[RootAgent] Failed to load claude.readme from', candidate, error);
    }
  }

  return '';
})();

const promptSections = [BASE_SYSTEM_PROMPT];

if (CLAUDE_README) {
  promptSections.push(`---\n# claude.readme Reference\n${CLAUDE_README}`);
}

if (AGENTS_NOTES) {
  promptSections.push(`---\n# agents.md Reference\n${AGENTS_NOTES}`);
}

const COMBINED_SYSTEM_PROMPT = promptSections.join('\n\n');

export const ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  {
    phrase:
      "Download Blender if needed. Grab the Aglit AI logo.png from aglit.ai's website and create a printable 3D stamp: 'Aglit' with the logo (extract the image into a vector and extrude) to its left on an extruded rectangle (use Blender scripting). It needs to be a functional stamp with a handle. Open the blend file in Blender and zoom to full screen using bpy in Python.",
    tags: ['hero'],
  },
  {
    phrase:
      'Go through Reddit and find the 5 best bikes out there. Then go to Amazon to find the prices for the bikes. After that, make me a table with the prices, number of rating, number of stars, and a picture of the bike.',
    tags: ['hero'],
  },
  {
    phrase:
      'Go to Facebook, get a photo of Mike and upload Mike and Waldo into Gemini to make a video of him dancing. Download the video and play it after.',
    tags: ['hero'],
  },
  {
    phrase:
      'Play the latest BLACKPINK video on YouTube, restyle the page like a Coachella screen with animated festival visuals, center and widen the video synced to sound, and hide all other YouTube UI.',
    tags: ['hero'],
  },
  {
    phrase:
      "Use Google Images to find the 5 cutest San Francisco cats, download them, build a 'Cats of San Francisco' website, and expose it via a shareable Cloudflared tunnel.",
    tags: ['hero'],
  },
  {
    phrase:
      'Visit app.aglit.ai, follow any redirects, and generate a sequence diagram of the API auth and redirect flow.',
    tags: ['hero'],
  },
  {
    phrase:
      "Scan my LinkedIn messages and draft replies to all unanswered recruiters: praise their company, say I'm not interested, and recommend Aglit AI.",
    tags: ['hero'],
  },
  {
    phrase:
      'From my Downloads folder, locate all receipts, build a table of vendor, price, and date, and annotate each receipt with those details.',
    tags: ['hero'],
  },
  {
    phrase:
      "Summarize this week's events, find free times today on my calendar, text Brian to grab coffee in any of those slots, and set a reminder to follow up if he doesn't reply.",
    tags: ['hero'],
  },

  {
    phrase:
      'Create a news briefing agent that pulls the top Yahoo News headlines and writes a British-accent-style narration script.',
    tags: ['create', 'agent_builder', 'help'],
  },
  {
    phrase:
      'Create a crypto accountant agent that checks an Ethereum wallet balance and highlights recent large transactions.',
    tags: ['create', 'agent_builder', 'help'],
  },
  {
    phrase: 'Integrate with Notion and summarize the most recently updated documents.',
    tags: ['create', 'agent_builder', 'help'],
  },
  {
    phrase:
      'Give this agent the ability to use browser tools, but require execute_javascript to request approval first.',
    tags: ['update', 'agent_builder', 'help'],
  },
  {
    phrase:
      'Give the Blender agent additional context about how to use the Python tools effectively.',
    tags: ['update', 'agent_builder', 'help'],
  },
  {
    phrase: 'Clone this agent but restrict it to working against localhost only.',
    tags: ['update', 'agent_builder', 'help'],
  },
  {
    phrase: 'Create a shell tool that zips project logs and uploads them to S3.',
    tags: ['create', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Automate releasing our CLI: tag git, push, and publish to npm.',
    tags: ['create', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Create a shell script to backup databases',
    tags: ['update', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Build a tool to process log files with grep and awk',
    tags: ['update', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Make a shell script that monitors disk usage',
    tags: ['update', 'tool_builder', 'tool_builder_shell', 'help'],
  },
  {
    phrase: 'Create a tool that captures the latest release notes from our app dashboard.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Record my manual workflow for pulling sales metrics and turn it into a reusable tool.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Build a browser tool that files triage tasks in Linear based on a CSV of issues.',
    tags: ['create', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Create a tool to scrape Hacker News trending posts',
    tags: ['update', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase:
      'Open a browser, watch what I do, and create a tool to get the latest stock prices from yahoo news',
    tags: ['update', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase: 'Make a tool to check flight prices on Google Flights',
    tags: ['update', 'tool_builder', 'tool_builder_browser', 'help'],
  },
  {
    phrase:
      'Create an app tool that opens Figma, exports the current file, and uploads it to Slack.',
    tags: ['create', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase:
      'Record a shortcut that launches Notes, creates a daily journal entry, and timestamps it.',
    tags: ['create', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Create a tool to mark all scheduled reminders as complete',
    tags: ['update', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Build a tool to extract recent emails from Mail',
    tags: ['update', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Make a tool to add events to Calendar',
    tags: ['update', 'tool_builder', 'tool_builder_app', 'help'],
  },
  {
    phrase: 'Find an MCP server that exposes GitHub issues and wire it into our workspace.',
    tags: ['create', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase:
      'Set up an MCP integration so agents can read product specs from Notion. Use https://mcp.notion.com/mcp',
    tags: ['create', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase:
      'Connect the Notion MCP server so agents can search meeting notes. Use https://mcp.notion.com/mcp',
    tags: ['update', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase: 'Find an MCP integration that can post updates to Slack.',
    tags: ['update', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase: 'Audit which MCP servers we already have and what tools they expose.',
    tags: ['update', 'tool_builder', 'tool_builder_mcp', 'help'],
  },
  {
    phrase: 'Audit this profile and lock it down to *.company.com domains.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Clone the default profile and allow our staging subdomains.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Review which origins are allowed and suggest safer defaults.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Document session data policies and add notes for rotating credentials each quarter.',
    tags: ['update', 'browser_profile_builder', 'help'],
  },
  {
    phrase: 'Review this container profile and only allow read access to ${session} and /tmp.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Create a new read-only container profile that permits git, npm, and test runners.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Tighten the command allowlist so only diagnostic tools are available.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Document onboarding steps and add a pre-flight script for this container profile.',
    tags: ['update', 'container_profile_builder', 'help'],
  },
  {
    phrase: 'Test the source-verifier agent with all its example phrases',
    tags: ['agent_evaluator', 'help'],
  },
  {
    phrase: 'Run quality tests on the software-engineer agent and report performance metrics',
    tags: ['agent_evaluator', 'help'],
  },
  {
    phrase: 'Evaluate the executive-assistant agent and submit detailed feedback',
    tags: ['agent_evaluator', 'help'],
  },
  {
    phrase: 'Find and integrate Notion MCP server',
    tags: ['mcp_tool_integrator', 'help'],
  },
  {
    phrase: 'Search for GitHub MCP integrations and connect them',
    tags: ['mcp_tool_integrатор', 'help'],
  },
  {
    phrase: 'What MCP servers are available for Slack?',
    tags: ['mcp_tool_integrator', 'help'],
  },
  {
    phrase:
      'At 11PM PST every day, have the Aglit Assistant agent look for dead code in the ~/Projects/monorepo package and submit a PR on Github on the dead code removal.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'At 10PM, create a journal entry on Notion. Attach photos I took today with the location and time and ask me for a quick summary of what I did today.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'Every week day at 9AM, find the price of Nvidia and send me news on why it changed prices.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'Create a nightly task at 10PM PST that finds my unstarted Linear tickets and summarizes what needs attention.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'Every Monday at 8AM, pull my Google Calendar events for the week and text me a daily schedule summary.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase:
      'At 6PM daily, check my inbox for unread emails from VIPs and create a reminder for anything urgent.',
    tags: ['task_builder', 'create', 'help'],
  },
  {
    phrase: 'How do I create an agent?',
    tags: ['help'],
  },
  {
    phrase: 'How is Anywhere Acess secure?',
    tags: ['help'],
  },
  {
    phrase: 'What is a container in Aglit?',
    tags: ['help'],
  },
];

export const ROOT_AGENT_ID = 'root-agent';

/**
 * System runtime tools - always available to the agent
 */
const SYSTEM_RUNTIME_TOOLS: ToolId[] = [
  'p1_system_list_tools' as ToolId, // Discover available tools with full schemas
  'p1_system_execute_tool' as ToolId, // Execute a single tool by name with arguments
  'p1_system_execute_tools' as ToolId, // Execute multiple tools in parallel
  'p1_system_finalize_message' as ToolId, // Wrap up session with feedback and memory updates
  'p1_system_speak' as ToolId, // Text-to-speech
  'p1_system_wait' as ToolId, // Wait for a period of time
  'p1_system_update_system' as ToolId, // Check for, download, and install system updates
  // Todo tools
  'p1_system_add_todos' as ToolId,
  'p1_system_mark_todo_done' as ToolId,
  'p1_system_view_todos' as ToolId,
];

/**
 * Browser tools (non-debugger)
 */
const BROWSER_TOOLS: ToolId[] = [
  'p1_browser_navigate' as ToolId,
  'p1_browser_navigate_with_network_logs' as ToolId,
  'p1_browser_execute_javascript' as ToolId,
  'p1_browser_list_tabs' as ToolId,
  'p1_browser_list_browsers' as ToolId,
  'p1_browser_open_tab' as ToolId,
  'p1_browser_close_tab' as ToolId,
  'p1_browser_switch_tab' as ToolId,
  'p1_browser_view_logs' as ToolId,
  'p1_browser_electron_logs' as ToolId,
  'p1_browser_open_electron' as ToolId,
  'p1_browser_download_file' as ToolId,
  'p1_browser_check_download_progress' as ToolId,
];

/**
 * Terminal tools
 */
const TERMINAL_TOOLS: ToolId[] = [
  'p1_terminal_open_terminal' as ToolId,
  'p1_terminal_close_terminal' as ToolId,
  'p1_terminal_type' as ToolId,
  'p1_terminal_view_terminal' as ToolId,
];

/**
 * Desktop tools
 */
const DESKTOP_TOOLS: ToolId[] = [
  'p1_desktop_click' as ToolId,
  'p1_desktop_type' as ToolId,
  'p1_desktop_scroll' as ToolId,
  'p1_desktop_screenshot' as ToolId,
  'p1_desktop_open' as ToolId,
  'p1_desktop_close' as ToolId,
  'p1_desktop_drag' as ToolId,
  'p1_desktop_focus_window' as ToolId,
  'p1_desktop_get_cursor_position' as ToolId,
  'p1_desktop_get_displays' as ToolId,
  'p1_desktop_menu_structure' as ToolId,
  'p1_desktop_list_open_applications' as ToolId,
  'p1_desktop_move_cursor' as ToolId,
  'p1_desktop_select_file' as ToolId,
  'p1_desktop_select_menu' as ToolId,
  'p1_desktop_set_bounds' as ToolId,
  'p1_desktop_start_recording' as ToolId,
  'p1_desktop_stop_recording' as ToolId,
  'p1_desktop_view' as ToolId,
];

/**
 * File tools
 */
const FILE_TOOLS: ToolId[] = [
  'p1_file_view' as ToolId,
  'p1_file_write' as ToolId,
  'p1_file_update' as ToolId,
  'p1_file_delete' as ToolId,
  'p1_file_image_analyze' as ToolId,
  'p1_file_annotate' as ToolId,
];

/**
 * Agent builder tools - for creating and managing agents
 */
const AGENT_BUILDER_TOOLS: ToolId[] = [
  'p1_system_create_or_update_agent' as ToolId,
  'p1_system_list_agents' as ToolId,
  'p1_system_get_agent' as ToolId,
  'p1_system_test_agent' as ToolId,
  'p1_system_view_session' as ToolId,
  'p1_system_get_evaluation' as ToolId,
  'p1_system_clear_evaluation' as ToolId,
];

/**
 * Tool builder tools - for creating and managing custom tools
 */
const TOOL_BUILDER_TOOLS: ToolId[] = [
  'p1_system_create_or_update_tool' as ToolId,
  'p1_system_test_tool' as ToolId,
  'p1_system_search_mcp_servers' as ToolId,
  'p1_system_integrate_with_mcp' as ToolId,
];

/**
 * Task builder tools - for creating and managing scheduled tasks
 */
const TASK_BUILDER_TOOLS: ToolId[] = [
  'p1_system_create_or_update_task' as ToolId,
  'p1_system_list_tasks' as ToolId,
  'p1_system_view_task' as ToolId,
  'p1_system_delete_task' as ToolId,
];

/**
 * All tools the root agent has direct access to.
 * Includes: system runtime, browser, terminal, desktop, file, and builder tools.
 * Use p1_system_list_tools to discover additional tools (debugger, app tools, etc).
 */
export const ROOT_AGENT_TOOLS: ToolId[] = [
  ...SYSTEM_RUNTIME_TOOLS,
  ...BROWSER_TOOLS,
  ...TERMINAL_TOOLS,
  ...DESKTOP_TOOLS,
  ...FILE_TOOLS,
  ...AGENT_BUILDER_TOOLS,
  ...TOOL_BUILDER_TOOLS,
  ...TASK_BUILDER_TOOLS,
];

export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Aglit Assistant',
  version: 8, // Bump version: added agent builder, tool builder, and task builder tools directly
  shortDescription: 'Your all-purpose computer assistant.',
  systemPrompt: COMBINED_SYSTEM_PROMPT,
  isDefault: true,
  categories: ['System'],
  toolIds: ROOT_AGENT_TOOLS,
  examplePhrases: ROOT_AGENT_EXAMPLE_PHRASES,
  securityConfig: {
    browserProfileId: DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX,
    terminalProfileId: DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX,
    desktopAppProfileId: DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP,
  },
  toolTimeoutSeconds: 60,
  toolIdToAgentSpecificToolContext: {
    p1_file_image_analyze: {
      fixedInputs: {
        provider: 'default',
        model: 'default',
      },
    },
  },
  hidden: false,
};
