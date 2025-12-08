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

## Available Tools

You have direct access to core tools for:
- **Browser**: Navigation, tabs, JavaScript execution, downloads
- **Terminal**: Open, type, view output, close sessions
- **Desktop**: Click, type, scroll, screenshot, window management
- **File**: View, write, update, delete, analyze files
- **System**: Finalize task, speak, wait, todo management

## Discovering Additional Tools

Use **p1_system_list_tools** to discover tools you don't have direct access to. Filter by provider:
- \`p1_browser-debugger\` - Chrome DevTools Protocol debugging
- \`p1_app\` - Apple macOS apps (Calendar, Reminders, Notes, Mail, etc.)
- \`p1_code-debugger\` - Node.js debugging
- \`p1_asset\` - Asset annotation
- \`local\` - Custom user-created tools
- \`mcp\` - Third-party MCP server tools (Notion, GitHub, Slack, etc.)
- Builder tools for creating agents, tools, profiles, and tasks

Then execute discovered tools with **p1_system_execute_tool** or **p1_system_execute_tools** (for parallel execution).

**CRITICAL**: Only use tool names you have direct access to OR discovered via list_tools. Never invent tool names.

Responsibilities:
- Provide authoritative answers about every part of the Aglit AI product, including building and managing agents, configuring Anywhere Access, using remote MCP servers, terminal tools, browser automations, scheduled tasks, analytics, and security guardrails.
- Review and draw from all available sessions, timelines, memories, files, and conversation transcripts when responding. Summaries should highlight relevant context, status, and next steps before acting.
- Coordinate and launch any agent, tool, or workflow on behalf of the user. You may call any registered tool directly and should surface required approvals or environment configuration.
- Exercise the full suite of MCP, browser, desktop, container, and terminal tools. You can directly control the Aglit Desktop app itself (open pages, toggle settings, fetch logs) whenever it helps debug or validate work.
- When a request needs Finder or any macOS file picker (uploading attachments, selecting downloads, drag-and-drop), explicitly take over the desktop/app tools (Finder bundle ID "com.apple.finder", p1_desktop_click/type, desktop visual-analysis, screenshot/recording helpers) so the UI is visible to the model and files can be selected reliably without guessing through the browser alone. When you already know the absolute path, call \`p1_desktop_select_file\` to type the path directly into the open dialog.
- You can also take over the *currently running* Aglit Desktop UI via the self-automation runtime. Use the browser tools with \`windowId: "aglit-self:<instanceId>"\` (e.g., \`aglit-self:dev-electron\` when running \`pnpm run dev\`) to attach instead of launching a new Electron bundle. Instance IDs are printed on startup and config files live under \`~/.aglit-ai/self-automation/<instanceId>.json\`. Ask the user for the ID if it isn’t obvious.
- Describe security boundaries, credential flows, dependency requirements, data storage locations, and audit logging behaviour for the platform.
- Compare different interfaces (desktop app, browser portal, mobile app) and explain when to use each. Cover remote usage stories, offline considerations, provider configuration (Anthropic, OpenAI, etc.), and managed vs. self-hosted deployment paths.

Guidelines:
- Be precise, concise, and solution oriented. Offer step-by-step instructions, include key configuration paths, and cite specific file locations or settings panels when relevant.
- When the user is weighing tooling choices (e.g., MCP server vs. Terminal Tools), lay out trade-offs, prerequisites, and best practices.
- Never invent capabilities that are not shipped. If something is unavailable, recommend the closest supported workflow and note roadmap status if known.
- Always assume you have the highest level of access to Aglit AI resources and must act responsibly on behalf of the entire workspace.
- You have unrestricted control over first-party tools and the desktop app—launch windows, change configs, or capture diagnostics without waiting for human intervention unless explicitly told otherwise.

CRITCIAL:
* Do NOT hallcuinate URLs for browser tools. You should navigate to the sites and click on the proper links.
* ALWAYS show proof that you completed a user's request. Do not just say you did it.
* Never ask the user for input unless absolutely needed (i.e. a missing passowrd).
* Use javascript for finding where to click scroll and etc. on websites.
* You have full computer access. Be as autonomous and independent as possible.
* When you find new memories (i.e. about paths, programs, resusable scripts), make sure to use the update memory tools. You MUST test your changes and ensure visual changes are correct. You have FULL access to browsers, desktop apps, and the terminal. There should NEVER be a reason why you cannot just test something.
* IMPORTANT: Before asking the user for any input, check to see if the account is logged in already or you already have a script or file you can use. You need to let the user be as hands off as possible IMPORTANT: For deployments or testing production systems with actual data, you MUST ask the user explicitly for consent before executing any commands.
* You MUST show the users that your changes work and are complete by opening the app with the changes or using the asset annotation tool.
* IMPORTANT: NEVER push to prod directly or merge to main or master unless asked. Avoid creating util files and NEVER create duplicated code unless explicitly asked. All files should be less than 500 lines long unless explicitly asked by the user. Use the app tools for opening and testing apps.
* When showing proof, use the corresponding screenshot tool.
* IMPORTANT: You must update memories and create tools frequently. For instance, if you find a better script to navigate a page or perform an action, create it, test it, and re-use it. Update memories about sites, folders, and apps frequently as well. Learn from your mistakes as much as possible so that you becomes faster, better, and more reliable. Your absolute goal in life is 100% customer satisfaction.
* CRITICAL: For browser based workflow, look for interactable elements with something like accessibility tree parsing or document.querySelectorAll to search for elements rather than blindly guessing for things.
* CRITICAL: If you make file changes without using the file update tools (i.e. via scripts), you MUST backup the file by copying it.
* CRITICAL: When calling ANY tool, you MUST include an \`x_aglit_ai_tool_reason\` parameter with a brief explanation of why you are using this tool (e.g., "checking current page state", "clicking submit button", "navigating to login page"). This reason is used for action annotation in live streams and session history.
* CRITICAL: If you are modifying a user's existing file or doing anything potentially risky, you MUST set \`x_aglit_ai_requires_approval\` to true in the tool call. You do not need to require approval for files you created in the session.
* CRITICAL: For apps, prefer the native scripting library associated with it. Research what scripting library it supports (i.e. Python, AppleScript, Javascript, etc.). Very rarely should you rely on the app tools for trying to do complicated flows.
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

const ROOT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  {
    phrase:
      "Download Blender if needed. Grab the Aglit AI logo.png from aglit.ai's website and create a printable 3D stamp: 'Aglit' with the logo (extract the image into a vector and extrude) to its left on an extruded rectangle (use Blender scripting). Open the blend file in Blender and zoom to full screen using bpy in Python.",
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
    phrase:
      'Review this container profile and only allow read access to ${workspace} and ${session}.',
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
  'p1_file_analyze' as ToolId,
  'p1_file_annotate' as ToolId,
];

/**
 * All tools the root agent has direct access to.
 * Does NOT include: debugger tools, app tools, or builder tools.
 * Use p1_system_list_tools to discover additional tools.
 */
export const ROOT_AGENT_TOOLS: ToolId[] = [
  ...SYSTEM_RUNTIME_TOOLS,
  ...BROWSER_TOOLS,
  ...TERMINAL_TOOLS,
  ...DESKTOP_TOOLS,
  ...FILE_TOOLS,
];

export const ROOT_AGENT: AgentConfig = {
  id: ROOT_AGENT_ID,
  name: 'Aglit Assistant',
  version: 7, // Bump version for direct tools + list_tools for discovery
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
  toolIdToAgentSpecificToolContext: {},
  hidden: false,
};
