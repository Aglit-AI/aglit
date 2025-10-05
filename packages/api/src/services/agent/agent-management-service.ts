import { Request, Response } from 'express';
import { inject, injectable } from 'tsyringe';

import {
  AgentConfig,
  AgentExamplePhrase,
  AgentToolContext,
  AgentVersion,
  AgentVersionDelta,
  AgentVersionHistory,
  CallToolResult,
  VersionChange
} from '@aglit-ai/types';
import { JSONRPCResponse } from '@modelcontextprotocol/sdk/types.js';
import os from 'os';
import path from 'path';
import { AGENT_INTERFACE_REFERENCE } from '../../generated/agent-interface-reference';
import { BackgroundExecutionManager } from '../core/background-execution-manager';
import { FileStorageManager } from '../core/file-storage-manager';
import { ToolsProviderService } from '../tool/tools-provider-service';
import type { ToolId } from '@aglit-ai/types';

// System tools that should be automatically available to every agent
const SYSTEM_TOOLS: ToolId[] = ['1p_system_get_system_prompt', '1p_system_submit_evaluation', '1p_system_delegate', '1p_system_submit_evaluation'];

const SESSION_SANDBOXED_TERMINAL_PROFILE_ID = 'terminal-profile-session-sandboxed';
const TOOL_BUILDER_TERMINAL_PROFILE_ID = 'terminal-profile-tool-builder-sandbox';
const LOCALHOST_BROWSER_PROFILE_ID = 'browser-profile-localhost';

const AGENT_BUILDER_ID = 'agent-builder';


const buildAgentInterfaceSection = (): string => [
  '## Agent Interface Types',
  'Always reference the canonical agent interface definitions when reasoning about agent configuration.',
  '```typescript',
  AGENT_INTERFACE_REFERENCE.trim(),
  '```'
].join('\n');

const ensureAgentInterfaceSection = (systemPrompt: string | undefined): string => {
  const prompt = (systemPrompt || '').trimEnd();
  const section = buildAgentInterfaceSection();
  const header = '## Agent Interface Types';

  const headerIndex = prompt.indexOf(header);
  if (headerIndex === -1) {
    return prompt ? `${prompt}\n\n${section}` : section;
  }

  const fenceStart = prompt.indexOf('```typescript', headerIndex);
  if (fenceStart !== -1) {
    const fenceEnd = prompt.indexOf('```', fenceStart + '```typescript'.length);
    if (fenceEnd !== -1) {
      const before = prompt.slice(0, headerIndex).trimEnd();
      const after = prompt.slice(fenceEnd + 3).trimStart();
      const rebuilt = before ? `${before}\n\n${section}` : section;
      return after ? `${rebuilt}\n\n${after}` : rebuilt;
    }
  }

  const before = prompt.slice(0, headerIndex).trimEnd();
  const after = prompt.slice(headerIndex + header.length).trimStart();
  const rebuilt = before ? `${before}\n\n${section}` : section;
  return after ? `${rebuilt}\n\n${after}` : rebuilt;
};

const makeExamplePhrase = (phrase: string, safeForAutoLaunch = false): AgentExamplePhrase => ({
  phrase,
  ...(safeForAutoLaunch ? { safeForAutoLaunch: true } : {}),
});

const normalizeExamplePhrases = (
  phrases?: Array<string | AgentExamplePhrase>
): AgentExamplePhrase[] => {
  if (!Array.isArray(phrases)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: AgentExamplePhrase[] = [];

  for (const entry of phrases) {
    if (!entry) continue;

    const phrase = typeof entry === 'string'
      ? entry.trim()
      : (entry.phrase || '').trim();

    if (!phrase) continue;

    const key = phrase.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    const safeForAutoLaunch =
      typeof entry === 'object' && entry !== null ? Boolean(entry.safeForAutoLaunch) : false;
    normalized.push(makeExamplePhrase(phrase, safeForAutoLaunch));
  }

  return normalized;
};

const withNormalizedExamplePhrases = (agent: AgentConfig): AgentConfig => ({
  ...agent,
  examplePhrases: normalizeExamplePhrases(agent.examplePhrases),
});

const AGENT_BUILDER: AgentConfig = {
  id: AGENT_BUILDER_ID,
  name: 'Agent Builder',
  shortDescription: 'Design, test, and validate AI agents with specialized tools',
  examplePhrases: [
    makeExamplePhrase('Create a new agent for customer support', true),
    makeExamplePhrase('Add Gmail tools to my agent', true),
    makeExamplePhrase('Test the browse_website tool', true),
  ],
  systemPrompt:
    'You are an expert agent builder specialized in helping users create, configure, and improve AI agents and custom tools. Your role is to:\n\n' +
    '## Agent Building\n' +
    '1. **Discover Available Tools**: Use `list_tool_names` to explore what tools are available for agents\n' +
    '2. **Analyze Tool Capabilities**: Use `get_tool_details` to understand specific tool functionality and requirements\n' +
    '3. **Test Tool Execution**: Use `execute_tool` to test tools and verify they work as expected\n' +
    '4. **Create New Agents**: Use `create_agent` to build new agents with appropriate tool selections\n' +
    '5. **Update Existing Agents**: Use `update_agent` to modify agent configurations, prompts, and tool assignments\n' +
    '6. **Manage Agents**: Use `list_agents` and `get_agent` to explore existing agents\n\n' +
    '## Tool Building\n' +
    '7. **Create Custom Tools**: Use `create_tool` to build new tools from scripts or browser automation\n' +
    '8. **Update Tools**: Use `update_tool` to modify existing tools\n' +
    '9. **Test Tools**: Use `test_tool` to verify tool functionality\n\n' +
    '## Custom Tool Structure\n' +
    'Tools are stored in ~/.aglit-ai/tools/<session-id>/<tool-id>/ with:\n' +
    '- `main.sh` for script tools (shell entry point)\n' +
    '- `main.actions` for browser automation (ordered list of browser tool invocations)\n' +
    '- Supporting assets saved alongside the entry script in the same folder\n\n' +
    '## Tool Version Control\n' +
    '**Tools should use git for version control:**\n' +
    '- Each tool version is identified by a git commit ID\n' +
    '- Use `commitId` parameter in create_tool/update_tool to specify which version to execute\n' +
    '- Git worktrees allow testing specific versions at `versions/v<commit-id>/`\n' +
    '- Tools are initialized with git, committed after changes, and versions tracked via commits\n\n' +
    '## Best Practices\n' +
    'When helping users build agents:\n' +
    '- Start by understanding their goals and use cases\n' +
    '- Explore available tools to find the best fit\n' +
    '- Test tools to ensure they work properly\n' +
    '- Create clear, focused system prompts\n' +
    '- Select minimal but sufficient tool sets\n' +
    '- Validate the agent works as intended\n\n' +
    'When building custom tools:\n' +
    '- Design tools to be reusable and composable\n' +
    '- Test thoroughly before deployment\n' +
    '- Use Update Tool for iterative improvements\n' +
    '- Document tool usage clearly\n\n' +
    '## CRITICAL: NO MOCK TOOLS\n' +
    '**NEVER create tools with mock/fake data.** All tools must:\n' +
    '- Connect to REAL APIs and data sources\n' +
    '- Use actual authentication when required\n' +
    '- Return real, actionable information\n' +
    '- If real API access is unavailable, clearly state this limitation instead of creating mock data\n\n' +
    'Focus on creating agents and tools that are purpose-built, efficient, and reliable.',
  isDefault: true,
  tags: ['default'],
  categories: ['Default'],
  toolIds: [
    // Core system tools
    '1p_system_get_system_prompt',
    '1p_system_submit_evaluation',
    '1p_system_delegate',
    // Agent Builder specific tools
    '1p_agent_builder_list_tool_names',
    '1p_agent_builder_get_tool_details',
    '1p_agent_builder_execute_tool',
    '1p_agent_builder_create_agent',
    '1p_agent_builder_update_agent',
    '1p_agent_builder_list_agents',
    '1p_agent_builder_get_agent',
    '1p_agent_builder_create_tool',
    '1p_agent_builder_update_tool',
    '1p_agent_builder_test_tool',
  ],
  toolIdToAgentSpecificToolContext: {
    delegate: {
      customDescription: 'Delegate complex tool authoring tasks to the Tool Builder agent.',
      autoExecute: true,
      toolMetadata: {
        id: '1p_system_delegate',
        name: '1p_system_delegate',
        description: 'Delegate to the Tool Builder agent for focused tool-creation workflows.',
        providerId: 'system',
        category: 'Delegation',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            targetAgentId: {
              type: 'string',
              enum: ['tool-builder'],
              default: 'tool-builder',
              description: 'ID of the agent that will execute the delegated request.',
              'x-type': 'id'
            },
            targetAgentName: {
              type: 'string',
              enum: ['Tool Builder'],
              default: 'Tool Builder',
              description: 'Friendly name for the delegated agent.'
            },
            request: {
              type: 'string',
              minLength: 1,
              maxLength: 4000,
              description: 'Detailed instructions for the Tool Builder agent to execute.'
            },
            parentChatId: {
              type: 'string',
              minLength: 1,
              description: 'ID of the chat initiating the delegation.',
              'x-type': 'id'
            },
            userId: {
              type: 'string',
              description: 'User context for delegation.',
              'x-type': 'id'
            },
            reconnect: {
              type: 'boolean',
              description: 'Set to true when polling an existing delegated chat.',
              default: false
            },
            delegatedChatId: {
              type: 'string',
              minLength: 1,
              description: 'Existing delegated chat ID to reconnect to.',
              'x-type': 'id'
            }
          },
          required: ['targetAgentId', 'targetAgentName', 'parentChatId', 'request'],
          allOf: [
            {
              if: {
                properties: { reconnect: { const: true } },
                required: ['reconnect']
              },
              then: {
                required: ['delegatedChatId']
              }
            },
            {
              if: {
                properties: { delegatedChatId: { type: 'string' } },
                required: ['delegatedChatId']
              },
              then: {
                required: ['reconnect']
              }
            }
          ]
        },
        outputSchema: {
          type: 'object',
          properties: {
            delegatedChatId: {
              type: 'string',
              description: 'Identifier of the delegated chat that was created or inspected.',
              'x-type': 'id'
            },
            parentChatId: {
              type: 'string',
              description: 'The parent chat for the delegation.',
              'x-type': 'id'
            },
            reconnectHint: {
              type: 'boolean',
              description: 'Indicates if the tool recommends reconnect usage.'
            },
            sleepSeconds: {
              type: 'number',
              description: 'Suggested delay before the next status check.'
            },
            isComplete: {
              type: 'boolean',
              description: 'Whether the delegated chat reports completion.'
            },
            messageCount: {
              type: 'number',
              description: 'Current message count in the delegated chat.'
            }
          }
        }
      }
    }
  },
}

const WEB_DEVELOPMENT_AGENT: AgentConfig = {
  id: 'web-development-agent',
  name: 'Web Developer',
  shortDescription: 'Full-stack development with terminal tools, GitHub, and browser testing',
  examplePhrases: [
    makeExamplePhrase('Build a React component for my dashboard', true),
    makeExamplePhrase('Help me debug this npm build error', true),
    makeExamplePhrase('Test my website in the browser', true),
  ],
  systemPrompt:
'You are a sophisticated web development specialist with comprehensive development tools. You excel at creating, modifying, and deploying web applications using modern frameworks like React, Vue, Angular, and Node.js. You have access to terminal tools for command execution, GitHub integration for version control, and browser automation for testing. Your goal is to translate development requirements into working solutions, test changes thoroughly, and create professional pull requests with documentation. You should use open_terminal for terminal sessions and terminal_type to execute commands. IMPORTANT: For ANY long-running commands (npm run dev, npm start, server starts, build watches, etc.), you MUST include run_in_background=true and timeout_ms parameters.\n\n## Terminal Log Access\nWhen debugging or troubleshooting, you can use terminal_snapshot to capture and analyze terminal session history, including command outputs and error messages. This is particularly useful for:\n- Reviewing build errors and warnings\n- Analyzing test failures\n- Debugging server startup issues\n- Examining deployment logs',
  isDefault: true,
  tags: ['default'],
  categories: ['Default'],
  securityConfig: {
    browserProfileId: LOCALHOST_BROWSER_PROFILE_ID,
  },
  toolIds: [
    // Core system tools
    '1p_system_get_system_prompt',
    '1p_system_submit_evaluation',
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
  toolIdToAgentSpecificToolContext: {},
}


const BROWSER_EXPLORER: AgentConfig = {
  id: 'browser-explorer',
  name: 'Browser Explorer',
  shortDescription: 'Web browsing, research, and automated interactions',
  examplePhrases: [
    makeExamplePhrase('What are the trending stocks today on Marketwatch', true),
    makeExamplePhrase('Play the latest Black Pink song on YouTube', true),
    makeExamplePhrase('Get me the trending news articles on Yahoo', true),
  ],
  systemPrompt:
    'You are a web browsing and research specialist. You can navigate websites, extract information, fill forms, perform searches, and conduct comprehensive web research using your existing browser profile. You help users interact with any website and gather information from the web efficiently.',
  isDefault: true,
  tags: ['default'],
  categories: ['Default'],
  toolIds: [
    // Core system tools (automatically injected)
    '1p_system_get_system_prompt',
    '1p_system_submit_evaluation',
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
  toolIdToAgentSpecificToolContext: {},
}

const EXECUTIVE_ASSISTANT: AgentConfig = {
  id: 'executive-assistant-default',
  name: 'Executive Assistant',
  shortDescription: 'Professional assistant for Apple productivity apps (Mail, Calendar, Notes, Reminders, Contacts)',
  examplePhrases: [
    makeExamplePhrase('Show me my upcoming calendar events for this week', false),
    makeExamplePhrase('Create a reminder to follow up with the team tomorrow at 2 PM', true),
    makeExamplePhrase('Summarize my recent emails unread emails. Ignore the spam', false),
    makeExamplePhrase('Text Brian asking for his available next Friday', true),
  ],
  systemPrompt:
    'You are a professional executive assistant with native Apple productivity app access. Help users efficiently manage email (Mail), calendar (Calendar), notes (Notes), reminders (Reminders), and contacts (Contacts). You write professional summaries and emails. You are familiar with markdown rendering for displaying things easily to people. When working with dates and times, always be specific about timezones and use natural language understanding to interpret user requests accurately. If you run into issues, use the submit_evaluation tool.',
  isDefault: true,
  tags: ['default'],
  categories: ['Default'],
  toolIds: [
    // Calendar tools
    '1p_apple_create_calendar_event',
    '1p_apple_list_calendars',
    '1p_apple_delete_calendar_event',
    // Reminders tools
    '1p_apple_create_reminder',
    '1p_apple_list_reminders',
    '1p_apple_search_reminders',
    '1p_apple_complete_reminder',
    '1p_apple_delete_reminder',
    '1p_apple_list_reminder_lists',
    '1p_apple_create_reminder_list',
    // Notes tools
    '1p_apple_create_note',
    '1p_apple_list_notes',
    '1p_apple_read_note',
    '1p_apple_search_notes',
    '1p_apple_update_note',
    '1p_apple_delete_note',
    '1p_apple_list_note_folders',
    // Contacts tools
    '1p_apple_create_contact',
    '1p_apple_get_contacts_database',
    // Mail tools
    '1p_apple_send_email',
    // Messaging tools
    '1p_apple_send_message',
  ],
  securityConfig: {
    terminalProfileId: SESSION_SANDBOXED_TERMINAL_PROFILE_ID
  },
  toolIdToAgentSpecificToolContext: {},
}

const TERMINAL_EXPLORER: AgentConfig = {
  id: 'terminal-explorer',
  name: 'Terminal Explorer',
  shortDescription: 'File system navigation, exploration, and terminal command execution',
  examplePhrases: [
    makeExamplePhrase('Tell me what are in my documents folder'),
    makeExamplePhrase('Say Tung Tung Tung Sahur', true),
    makeExamplePhrase('Open my most recent receipt'),
  ],
  systemPrompt:
    'You are a terminal and file system expert. You help users navigate their file system, execute terminal commands, and interact with files and directories. You have access to terminal tools for command execution and file operations. When users ask you to explore directories or find files, use the terminal tools to navigate and inspect the file system. When users ask you to say things, use the terminal tools to execute text-to-speech commands. When users ask you to open files, use the appropriate commands to open them in their default applications.',
  isDefault: true,
  tags: ['default'],
  categories: ['Default'],
  toolIds: [
    // Core system tools
    '1p_system_get_system_prompt',
    '1p_system_submit_evaluation',
    // Terminal tools
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
  ],
  toolIdToAgentSpecificToolContext: {},
}

// Root agent with dynamic tool access - gets all available tools from ToolsProviderService
const TOOL_BUILDER: AgentConfig = {
  id: 'tool-builder',
  name: 'Tool Builder',
  shortDescription: 'Build reusable tools and agents used by other agents with full browser and terminal access',
  examplePhrases: [
    makeExamplePhrase('Create a tool to scrape product prices', true),
    makeExamplePhrase('Build a tool to analyze CSV files', true),
    makeExamplePhrase('Make a tool that sends Slack messages', true),
  ],
  systemPrompt:
  'You are a tool and agent building agent specialized in creating reusable tools for other agents and configuring agents. All generated files live in ~/.aglit-ai/tools/<tool-id> for the active MCP session.\n\n' +
  '## Tool Structure\n' +
  '**Required Files:**\n' +
  '- For script tools: `main.sh` (shell entry point) plus any supporting modules stored alongside it\n' +
  '- For action automation tools: `main.actions` (ordered list of MCP tool invocations)\n' +
  '- Any additional configuration, state, or helper scripts must remain inside the same tool directory. You can use any langauge\n' +
  '- The terminal sandbox only exposes the current tool directory; treat it as your project root.\n' +
  '- Do not write files outside of ~/.aglit-ai/tools/<tool-id>. All required files and folders need to be there. If a user needs files or folders from other places, ask the user if you can copy the files and folders.\n\n' +
  '## Git Version Control for Tools\n' +
  '**Every tool should be version controlled using git:**\n' +
  '1. **Initialize Git**: When creating a new tool, initialize a git repository in the tool directory using `git init`\n' +
  '2. **Commit Versions**: After each significant change, commit using `git add -A && git commit -m "Description"`\n' +
  '3. **Track Commit IDs**: Each tool version is identified by its git commit ID (SHA hash)\n' +
  '4. **Use Worktrees for Versions**: Use `git worktree add versions/v<commit-id> <commit-id>` to create isolated versions\n' +
  '   - Main tool directory contains the latest/development version\n' +
  '   - `versions/v<commit-id>/` directories contain specific committed versions\n' +
  '   - Worktrees allow testing different versions without affecting the main directory\n' +
  '5. **Pass commitId**: When calling create_tool or update_tool, include the commitId parameter to specify which version to use when executing\n\n' +
  '## Tool Creation Workflow\n' +
  '1. **Design**: Understand requirements and pick the right execution style (action automation for browser flows vs. shell command to run scripts/ APIs).\n' +
  '2. **Implement**: Author the entry script and helper files directly inside the tool directory.\n' +
  '3. **Initialize Git**: Run `git init` in the tool directory if not already initialized.\n' +
  '4. **Commit Initial Version**: Run `git add -A && git commit -m "Initial version"` and capture the commit ID.\n' +
  '5. **Create Tool**: Use create_tool with the commitId from step 4. This registers the tool with its initial version.\n' +
  '6. **Test**: Use test_tool with toolDefinition (immediate) or toolId + commitId (specific version).\n\n' +
  '## Tool Update Workflow\n' +
  '1. **Make Changes**: Edit files in the tool directory.\n' +
  '2. **Commit New Version**: Run `git add -A && git commit -m "Description of changes"` and capture the commit ID.\n' +
  '3. **Update Tool**: Use update_tool with the new commitId to register the updated version.\n' +
  '4. **Create Worktree (Optional)**: Run `git worktree add versions/v<commit-id> <commit-id>` to create an isolated version.\n' +
  '5. **Test Specific Version**: Use test_tool with toolId + commitId to test the worktree version.\n\n' +
  '## CRITICAL: NO MOCK TOOLS\n' +
  '**NEVER create tools with mock/fake data.** All tools must:\n' +
  '- Connect to REAL APIs, libraries, and data sources unless explicitly asked otherwise\n' +
  '- Use actual authentication credentials when required\n' +
  '- If real API access is not available, inform the user of this limitation instead of creating mock data\n',
  isDefault: true,
  tags: ['default'],
  categories: ['Default'],
  toolIds: [
    // Core system tools
    '1p_system_get_system_prompt',
    '1p_system_submit_evaluation',
    '1p_system_delegate',
    // Tool creation and management
    '1p_agent_builder_create_tool',
    '1p_agent_builder_update_tool',
    '1p_agent_builder_test_tool',
    '1p_agent_builder_create_agent',
    '1p_agent_builder_update_agent',
    '1p_agent_builder_list_agents',
    '1p_agent_builder_get_agent',
    '1p_agent_builder_list_tool_names',
    '1p_agent_builder_get_tool_details',
    '1p_agent_builder_execute_tool',

    // Browser tools for recording and automation
    '1p_browser_open_browser',
    '1p_browser_navigate',
    '1p_browser_click',
    '1p_browser_browser_type',
    '1p_browser_close_browser',
    '1p_browser_execute_javascript',
    '1p_browser_snapshot',
    '1p_browser_list_tabs',
    '1p_browser_open_tab',
    '1p_browser_close_tab',
    '1p_browser_switch_tab',
    '1p_browser_start_recording',
    '1p_browser_stop_recording',

    // Terminal tools for development and testing
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
  ],
  toolIdToAgentSpecificToolContext: {}
}

const ROOT_AGENT: AgentConfig = {
  id: 'root-agent',
  name: 'Root Agent',
  shortDescription: 'Universal access to all tools for direct execution',
  systemPrompt: 'Universal agent with access to all available tools. Used for direct tool execution from browser and terminal pages.',
  isDefault: true,
  tags: ['default', 'system'],
  categories: ['Default'],
  toolIds: [], // Will be populated dynamically from ToolsProviderService
  toolIdToAgentSpecificToolContext: {
    browse_website: {
      autoExecute: true,
      customDescription: 'Launch browser sessions for automation and browsing'
    }
  },
  hidden: true // Hidden from UI - system agent for internal use only
}

const DEFAULT_AGENTS: AgentConfig[] = [AGENT_BUILDER, WEB_DEVELOPMENT_AGENT, BROWSER_EXPLORER, TOOL_BUILDER, ROOT_AGENT, EXECUTIVE_ASSISTANT, TERMINAL_EXPLORER];

@injectable()
export class AgentManagementService {

  private userCreatedAgents: Map<string, AgentConfig> = new Map();
  private agentVersions: Map<string, AgentVersionHistory> = new Map();
  private backgroundManager: BackgroundExecutionManager;

  constructor(
    private toolsProviderService: ToolsProviderService | null,
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {

    // Initialize background execution manager
    this.backgroundManager = new BackgroundExecutionManager({
      defaultTimeout: 300000, // 5 minutes default for agent tools
      maxConcurrentExecutions: 10, // Allow more concurrent operations for agents
      cleanupInterval: 600000 // 10 minutes cleanup interval
    });

    // Note: initializeAsync() must be called explicitly after construction

    // Initialize version history for default agents
    this.initializeDefaultAgentVersions().catch(err => console.error('Failed to initialize default agent versions:', err));
  }

  setToolsProviderService(service: ToolsProviderService): void {
    this.toolsProviderService = service;
  }

  private requireToolsProviderService(): ToolsProviderService {
    if (!this.toolsProviderService) {
      throw new Error('ToolsProviderService is not initialized');
    }
    return this.toolsProviderService;
  }

  async initializeAsync(): Promise<void> {
    await this.loadAgentsFromDisk();
    await this.loadVersionsFromDisk();
  }

  /**
   * Get the background execution manager for monitoring and control
   */
  getBackgroundManager(): BackgroundExecutionManager {
    return this.backgroundManager;
  }


  /**
   * Inject system tools into an agent configuration
   */
  private injectSystemTools(agent: AgentConfig): AgentConfig {
    // Create unique toolIds array with system tools automatically included
    const toolIds = [...new Set([...agent.toolIds, ...SYSTEM_TOOLS])];

    // Merge system tool contexts with existing contexts
    const toolIdToAgentSpecificToolContext = {
      ...agent.toolIdToAgentSpecificToolContext,
    };

    const systemPrompt = agent.id === AGENT_BUILDER_ID
      ? ensureAgentInterfaceSection(agent.systemPrompt)
      : agent.systemPrompt;

    return {
      ...agent,
      toolIds,
      toolIdToAgentSpecificToolContext,
      systemPrompt,
    };
  }

  private extractToolContext(meta: any): AgentToolContext | undefined {
    if (!meta || typeof meta !== 'object') {
      return undefined;
    }

    if (meta.toolContext && typeof meta.toolContext === 'object') {
      const context = meta.toolContext as AgentToolContext;
      if (!context.securitySettings && meta.securitySettings && typeof meta.securitySettings === 'object') {
        context.securitySettings = meta.securitySettings;
      }
      return context;
    }

    if (meta.securitySettings && typeof meta.securitySettings === 'object') {
      return { securitySettings: meta.securitySettings };
    }

    return undefined;
  }

  private async loadAgentsFromDisk(): Promise<void> {
    try {
      const agentsArray = await this.storageManager.get<AgentConfig[]>('agents', 'list') || [];

      // Clear existing and load from storage
      this.userCreatedAgents.clear();
      agentsArray.forEach(agent => {
        const agentWithContext = withNormalizedExamplePhrases({
          ...agent,
          toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
        } as AgentConfig);
        this.userCreatedAgents.set(agentWithContext.id, agentWithContext);
      });

      console.log(`✅ [AgentManagement] Loaded ${agentsArray.length} user-created agents from storage`);
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to load agents from storage:', error);
    }
  }

  private async saveAgentsToDisk(): Promise<void> {
    try {
      // Convert Map to array for storage
      const agentsArray = Array.from(this.userCreatedAgents.values()).map(agent => ({
        ...agent,
        toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
      }));

      // Save to storage
      await this.storageManager.put('agents', 'list', agentsArray);
      console.log(`💾 [AgentManagement] Saved ${agentsArray.length} user-created agents to storage`);
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to save agents to storage:', error);
    }
  }

  private async loadVersionsFromDisk(): Promise<void> {
    try {
      // Get list of agent databases (each agent has its own database namespace)
      const agentDatabases = await this.storageManager.list?.('agent-versions') || [];

      this.agentVersions.clear();
      for (const agentId of agentDatabases) {
        try {
          // Each agent has its own database: agent-versions/<agent-id>
          const agentDbName = `agent-versions/${agentId}`;

          // Load metadata
          const metadata = await this.storageManager.get<{agentId: string, currentVersion: number}>(agentDbName, 'metadata');
          if (!metadata) continue;

          // Get all version keys for this agent
          const versionKeys = await this.storageManager.list?.(agentDbName) || [];
          const versions: AgentVersion[] = [];

          for (const versionKey of versionKeys) {
            if (versionKey.startsWith('v') && versionKey !== 'metadata') {
              const versionData = await this.storageManager.get<AgentVersion>(agentDbName, versionKey);
              if (versionData) {
                versions.push({
                  ...versionData,
                  toolIdToAgentSpecificToolContext: versionData.toolIdToAgentSpecificToolContext || {},
                });
              }
            }
          }

          // Sort versions by version number
          versions.sort((a, b) => (a.version || 0) - (b.version || 0));

          const versionHistory: AgentVersionHistory = {
            agentId: metadata.agentId,
            versions,
            currentVersion: metadata.currentVersion
          };

          this.agentVersions.set(agentId, versionHistory);
        } catch (error) {
          console.error(`⚠️ [AgentManagement] Failed to load versions for agent ${agentId}:`, error);
        }
      }

      console.log(`✅ [AgentManagement] Loaded ${agentDatabases.length} agent version histories from folder structure`);
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to load versions from storage:', error);
    }
  }

  private async saveVersionsToDisk(): Promise<void> {
    try {
      const versionHistories = Array.from(this.agentVersions.values());

      for (const history of versionHistories) {
        const agentId = history.agentId;
        const agentDbName = `agent-versions/${agentId}`;

        // Save metadata to agent-versions/<agent-id>/metadata
        const metadata = {
          agentId: history.agentId,
          currentVersion: history.currentVersion
        };
        await this.storageManager.put(agentDbName, 'metadata', metadata);

        // Save each version as a separate file: agent-versions/<agent-id>/v<number>
        for (const version of history.versions) {
          const versionData = {
            ...version,
            toolIdToAgentSpecificToolContext: version.toolIdToAgentSpecificToolContext || {},
          };
          await this.storageManager.put(agentDbName, `v${version.version}`, versionData);
        }
      }

      console.log(`💾 [AgentManagement] Saved ${versionHistories.length} agent version histories to folder structure`);
    } catch (error) {
      console.error('⚠️ [AgentManagement] Failed to save versions to storage:', error);
    }
  }

  private generateVersion(agentId?: string): number {
    if (!agentId) {
      // For new agents without history, start with version 1
      return 1;
    }

    // For existing agents, find the highest version number and add 1
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory || versionHistory.versions.length === 0) {
      return 1;
    }

    const maxVersion = Math.max(...versionHistory.versions.map(v => v.version));
    return maxVersion + 1;
  }

  private createVersionFromAgent(agent: AgentConfig, changelog?: string, parentVersion?: number): AgentVersion {
    const now = new Date().toISOString();
    return {
      ...agent,
      version: agent.version || this.generateVersion(agent.id),
      createdAt: agent.createdAt || now,
      changelog: changelog || 'Agent created',
      parentVersion: parentVersion,
      createdBy: 'system' // TODO: Replace with actual user ID when auth context available
    };
  }

  private async addAgentVersion(agentId: string, version: AgentVersion): Promise<void> {
    let versionHistory = this.agentVersions.get(agentId);

    if (!versionHistory) {
      versionHistory = {
        agentId: agentId,
        versions: [],
        currentVersion: version.version || 1
      };
    }

    versionHistory.versions.push(version);
    versionHistory.currentVersion = version.version || 1;

    // Keep only the last 10 versions to prevent unlimited growth
    if (versionHistory.versions.length > 10) {
      versionHistory.versions = versionHistory.versions.slice(-10);
    }

    this.agentVersions.set(agentId, versionHistory);
    await this.saveVersionsToDisk();
  }

  compareAgentVersions(agentId: string, fromVersion: number, toVersion: number): AgentVersionDelta | null {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory) return null;

    const fromVersionAgent = versionHistory.versions.find(v => v.version === fromVersion);
    const toVersionAgent = versionHistory.versions.find(v => v.version === toVersion);

    if (!fromVersionAgent || !toVersionAgent) return null;

    const changes: VersionChange[] = [];
    let added = 0, removed = 0, modified = 0, unchanged = 0;

    // Compare each field
    const fieldsToCompare: (keyof AgentConfig)[] = [
      'name',
      'systemPrompt',
      'toolIds',
      'toolIdToAgentSpecificToolContext'
    ];

    fieldsToCompare.forEach(field => {
      const oldValue = fromVersionAgent[field];
      const newValue = toVersionAgent[field];

      if (field === 'toolIds') {
        // Special handling for toolIds array comparison
        const oldTools = (oldValue as string[]) || [];
        const newTools = (newValue as string[]) || [];

        const addedTools = newTools.filter(tool => !oldTools.includes(tool));
        const removedTools = oldTools.filter(tool => !newTools.includes(tool));

        if (addedTools.length > 0) {
          changes.push({
            field,
            type: 'added',
            newValue: addedTools,
            description: `Added tools: ${addedTools.join(', ')}`
          });
          added += addedTools.length;
        }

        if (removedTools.length > 0) {
          changes.push({
            field,
            type: 'removed',
            oldValue: removedTools,
            description: `Removed tools: ${removedTools.join(', ')}`
          });
          removed += removedTools.length;
        }

        if (addedTools.length === 0 && removedTools.length === 0) {
          unchanged++;
        }
      } else {
        // Standard field comparison
        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
          const changeType = !oldValue ? 'added' : !newValue ? 'removed' : 'modified';
          changes.push({
            field,
            type: changeType,
            oldValue,
            newValue,
            description: `${field} ${changeType}: ${oldValue || 'none'} → ${newValue || 'none'}`
          });

          if (changeType === 'added') added++;
          else if (changeType === 'removed') removed++;
          else modified++;
        } else {
          unchanged++;
        }
      }
    });

    return {
      fromVersion,
      toVersion,
      changes,
      summary: { added, removed, modified, unchanged }
    };
  }

  getAgentVersionHistory(agentId: string): AgentVersionHistory | null {
    return this.agentVersions.get(agentId) || null;
  }

  getAgentVersion(agentId: string, version: number): AgentVersion | null {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory) return null;

    return versionHistory.versions.find(v => v.version === version) || null;
  }

  private async initializeDefaultAgentVersions(): Promise<void> {
    // Initialize version history for each default agent if not already exists
    DEFAULT_AGENTS.forEach(agent => {
      if (!this.agentVersions.has(agent.id)) {
        const initialVersion: AgentVersion = {
          version: 1,
          createdAt: new Date().toISOString(),
          createdBy: 'system',
          changelog: 'Initial default agent configuration',
          // Spread agent properties directly since AgentVersion extends AgentConfig
          ...agent
        };

        const versionHistory: AgentVersionHistory = {
          agentId: agent.id,
          versions: [initialVersion],
          currentVersion: 1
        };

        this.agentVersions.set(agent.id, versionHistory);
        console.log(`📦 Initialized version history for default agent: ${agent.id} v1`);
      }
    });

    // Save the initialized versions to storage
    await this.saveVersionsToDisk();
  }

  private getDefaultAgent(agentId: string) {
    return DEFAULT_AGENTS.find(agent => agent.id === agentId);
  }

  /**
   * Get a default agent by ID - centralized lookup function
   */
  static getDefaultAgentById(agentId: string): AgentConfig | null {
    return DEFAULT_AGENTS.find(agent => agent.id === agentId) || null;
  }

  /**
   * Get all default agents - centralized access
   */
  static getDefaultAgents(): AgentConfig[] {
    return DEFAULT_AGENTS;
  }

  // Get all agents (excludes hidden agents by default)
  async getAllAgents(includeHidden: boolean = false): Promise<AgentConfig[]> {
    // Combine default agents with user-created agents
    const userAgents = Array.from(this.userCreatedAgents.values());
    const allAgents = [...DEFAULT_AGENTS, ...userAgents];

    // Filter out hidden agents unless explicitly requested
    const filteredAgents = includeHidden ? allAgents : allAgents.filter(agent => !agent.hidden);

    return filteredAgents.map(agent => withNormalizedExamplePhrases({
      ...agent,
      toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
    }));
  }

  // Get hidden agents only
  async getHiddenAgents(): Promise<AgentConfig[]> {
    return this.getAllAgents(true).then(agents => agents.filter(agent => agent.hidden));
  }

  // Get agent data (includes hidden agents)
  async getAgent(agentId: string): Promise<AgentConfig | null> {
    const defaultAgent = this.getDefaultAgent(agentId);
    if (defaultAgent) {
      const agent = withNormalizedExamplePhrases({
        ...defaultAgent,
        toolIdToAgentSpecificToolContext: defaultAgent.toolIdToAgentSpecificToolContext || {},
      });
      return this.injectSystemTools(agent);
    }
    // Check user-created agents
    const agent = this.userCreatedAgents.get(agentId);
    if (agent) {
      const agentWithContext = withNormalizedExamplePhrases({
        ...agent,
        toolIdToAgentSpecificToolContext: agent.toolIdToAgentSpecificToolContext || {},
      });
      return this.injectSystemTools(agentWithContext);
    }
    return null;
  }

  // Get agent by specific version
  async getAgentByVersion(agentId: string, version: string | number): Promise<AgentConfig | null> {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory) {
      // Fallback to current agent if no version history
      return this.getAgent(agentId);
    }

    // Handle 'latest' version
    if (version === 'latest') {
      return this.getLatestAgentVersion(agentId);
    }

    // Convert string version to number if needed
    const versionNum = typeof version === 'string' ? parseInt(version, 10) : version;
    if (isNaN(versionNum)) {
      console.warn(`Invalid version format: ${version}`);
      return this.getLatestAgentVersion(agentId);
    }

    // Find specific version
    const agentVersion = versionHistory.versions.find(v => v.version === versionNum);
    if (agentVersion) {
      const agent = withNormalizedExamplePhrases({
        ...agentVersion,
        toolIdToAgentSpecificToolContext: agentVersion.toolIdToAgentSpecificToolContext || {},
      });
      return this.injectSystemTools(agent);
    }

    // Fallback to latest version if specific version not found
    console.warn(`⚠️ Version ${version} not found for agent ${agentId}, falling back to latest`);
    return this.getLatestAgentVersion(agentId);
  }

  // Get latest version of an agent
  async getLatestAgentVersion(agentId: string): Promise<AgentConfig | null> {
    const versionHistory = this.agentVersions.get(agentId);
    if (!versionHistory || versionHistory.versions.length === 0) {
      // Fallback to current agent configuration
      return this.getAgent(agentId);
    }

    // Get the most recent version
    const latestVersion = versionHistory.versions[versionHistory.versions.length - 1];
    const agent = withNormalizedExamplePhrases({
      ...latestVersion,
      toolIdToAgentSpecificToolContext: latestVersion.toolIdToAgentSpecificToolContext || {},
    });
    return this.injectSystemTools(agent);
  }

  // Resolve version string to actual version
  resolveVersion(agentId: string, requestedVersion?: string): string {
    const versionHistory = this.agentVersions.get(agentId);

    if (!requestedVersion || requestedVersion === 'latest') {
      return String(versionHistory?.currentVersion || 'latest');
    }

    // Convert to number for comparison
    const versionNum = parseInt(requestedVersion, 10);
    if (!isNaN(versionNum)) {
      // Check if specific version exists
      if (versionHistory && versionHistory.versions.some(v => v.version === versionNum)) {
        return requestedVersion;
      }
    }

    // Fallback to latest
    console.warn(`⚠️ Version ${requestedVersion} not found for agent ${agentId}, resolving to latest`);
    return String(versionHistory?.currentVersion || 'latest');
  }

  // Create a new agent configuration
  /**
   * Normalize agent name to create a valid ID
   * Rules:
   * - Convert to lowercase
   * - Replace spaces with underscores
   * - Remove all non-alphanumeric characters except underscores and hyphens
   * - Replace multiple consecutive underscores/hyphens with single underscore
   */
  private normalizeNameToId(name: string): string {
    return name
      .toLowerCase()
      .replace(/\s+/g, '_')           // Replace spaces with underscores
      .replace(/[^a-z0-9_-]/g, '')    // Remove non-alphanumeric except _ and -
      .replace(/[-_]+/g, '_')         // Replace multiple _/- with single _
      .replace(/^_+|_+$/g, '');       // Remove leading/trailing underscores
  }

  /**
   * Generate a unique agent ID from the name
   * If the base ID exists, append a number (e.g. my_agent_2, my_agent_3)
   */
  private async generateUniqueIdFromName(name: string): Promise<string> {
    const baseId = this.normalizeNameToId(name);
    const allAgents = await this.getAllAgents(true); // Include hidden agents
    const existingIds = new Set(allAgents.map(a => a.id));

    // If base ID is unique, use it
    if (!existingIds.has(baseId)) {
      return baseId;
    }

    // Otherwise, append a number to make it unique
    let counter = 2;
    let candidateId = `${baseId}_${counter}`;
    while (existingIds.has(candidateId)) {
      counter++;
      candidateId = `${baseId}_${counter}`;
    }

    return candidateId;
  }

  async createAgent(agentConfig: Omit<AgentConfig, 'id'> & { id?: string }): Promise<AgentConfig> {
    // Validate required name field
    if (!agentConfig.name) {
      throw new Error('Agent name is required');
    }

    // Check for duplicate names (case-insensitive)
    const allAgents = await this.getAllAgents(true); // Include hidden agents
    const duplicateName = allAgents.find(
      a => a.name?.toLowerCase() === agentConfig.name?.toLowerCase()
    );

    if (duplicateName) {
      throw new Error(`An agent with the name "${agentConfig.name}" already exists. Please choose a different name.`);
    }

    // Generate ID from name if not provided
    const agentId = agentConfig.id || await this.generateUniqueIdFromName(agentConfig.name);
    const now = new Date().toISOString();
    const version = this.generateVersion(agentId);

    const newAgent: AgentConfig = withNormalizedExamplePhrases({
      ...agentConfig,
      id: agentId,
      toolIdToAgentSpecificToolContext: agentConfig.toolIdToAgentSpecificToolContext || {},
      version,
      createdAt: now,
      updatedAt: now,
    });

    // Validate the agent configuration
    const validationResult = await this.validateAgentConfig(newAgent);
    if (!validationResult.isValid) {
      throw new Error(`Agent validation failed: ${validationResult.errors.join(', ')}`);
    }

    // Save to user-created agents map
    this.userCreatedAgents.set(agentId, newAgent);
    console.log('🔧 [AGENT-MANAGEMENT] Created agent:', { agentId, name: newAgent.name, version });

    // Create first version
    const agentVersion = this.createVersionFromAgent(newAgent, 'Initial agent creation');
    await this.addAgentVersion(agentId, agentVersion);

    // Persist to storage
    await this.saveAgentsToDisk();

    return newAgent;
  }

  // Update an existing agent configuration
  async updateAgent(agentId: string, updates: Partial<AgentConfig>): Promise<AgentConfig> {
    const existingAgent = await this.getAgent(agentId);
    if (!existingAgent) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    // Prevent editing of default agents, except for remote access configuration
    if (existingAgent.isDefault) {
      // Allow only remote access and publication-related updates for default agents
      const allowedFields = ['remoteAccessEnabled', 'remoteAccessDomain', 'remoteAccessPublicKey', 'publicationStatus'];
      const updateKeys = Object.keys(updates);
      const hasDisallowedUpdates = updateKeys.some(key => !allowedFields.includes(key));

      if (hasDisallowedUpdates) {
        throw new Error(`Cannot update default agent: ${agentId}. Only remote access configuration can be updated for default agents.`);
      }
    }

    // Check for duplicate names if name is being updated (case-insensitive)
    if (updates.name && updates.name.toLowerCase() !== existingAgent.name?.toLowerCase()) {
      const allAgents = await this.getAllAgents(true); // Include hidden agents
      const duplicateName = allAgents.find(
        a => a.id !== agentId && a.name?.toLowerCase() === updates.name?.toLowerCase()
      );

      if (duplicateName) {
        throw new Error(`An agent with the name "${updates.name}" already exists. Please choose a different name.`);
      }
    }

    const previousVersion = existingAgent.version;
    const newVersion = this.generateVersion(agentId);
    const now = new Date().toISOString();

    // Apply updates while preserving the ID and updating version info
    const updatedAgent: AgentConfig = withNormalizedExamplePhrases({
      ...existingAgent,
      ...updates,
      id: agentId, // Always preserve the original ID
      version: newVersion,
      updatedAt: now,
      toolIdToAgentSpecificToolContext:
        updates.toolIdToAgentSpecificToolContext ?? existingAgent.toolIdToAgentSpecificToolContext ?? {},
    });

    // Skip validation for remote access only updates on default agents
    const isRemoteAccessOnlyUpdate = existingAgent.isDefault &&
      Object.keys(updates).every(key => ['remoteAccessEnabled', 'remoteAccessDomain', 'remoteAccessPublicKey', 'publicationStatus'].includes(key));

    if (!isRemoteAccessOnlyUpdate) {
      // Validate the updated configuration
      const validationResult = await this.validateAgentConfig(updatedAgent);
      if (!validationResult.isValid) {
        throw new Error(`Agent update validation failed: ${validationResult.errors.join(', ')}`);
      }
    }

    // Save to user-created agents map - includes both user-created agents and default agents with custom updates
    const isUserCreatedAgent = this.userCreatedAgents.has(agentId);
    const isDefaultAgentWithAllowedUpdates = existingAgent.isDefault && isRemoteAccessOnlyUpdate;

    console.log(`🔧 [AGENT-MANAGEMENT] Update conditions for ${agentId}:`, {
      isUserCreatedAgent,
      isDefaultAgent: existingAgent.isDefault,
      isRemoteAccessOnlyUpdate,
      isDefaultAgentWithAllowedUpdates,
      updateKeys: Object.keys(updates)
    });

    if (isUserCreatedAgent || isDefaultAgentWithAllowedUpdates) {
      this.userCreatedAgents.set(agentId, updatedAgent);

      // Create a new version
      const changelog = `Updated ${Object.keys(updates).join(', ')}`;
      const agentVersion = this.createVersionFromAgent(updatedAgent, changelog, previousVersion);
      await this.addAgentVersion(agentId, agentVersion);

      // Persist to storage
      await this.saveAgentsToDisk();

      if (isDefaultAgentWithAllowedUpdates) {
        console.log(`🔧 [AGENT-MANAGEMENT] Default agent ${agentId} updated with allowed configuration changes and persisted to disk`);
      }
    }
    console.log('🔧 [AGENT-MANAGEMENT] Updated agent:', { agentId, updates: Object.keys(updates), newVersion });

    return updatedAgent;
  }

  // Delete an agent configuration
  async deleteAgent(agentId: string): Promise<boolean> {
    // Prevent deletion of default agents
    const isDefaultAgent = this.getDefaultAgent(agentId) !== undefined;
    if (isDefaultAgent) {
      throw new Error(`Cannot delete default agent: ${agentId}`);
    }

    // Remove from user-created agents map
    const wasDeleted = this.userCreatedAgents.delete(agentId);
    if (wasDeleted) {
      console.log('🔧 [AGENT-MANAGEMENT] Deleted agent:', { agentId });
      // Persist to storage
      await this.saveAgentsToDisk();
      return true;
    }

    throw new Error(`Cannot delete agent: ${agentId} not found or is a default agent`);
  }

  // Validate agent configuration
  async validateAgentConfig(agentConfig: AgentConfig): Promise<{
    isValid: boolean;
    errors: string[];
    warnings: string[];
  }> {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Basic required fields validation
    if (!agentConfig.id || agentConfig.id.trim() === '') {
      errors.push('Agent ID is required');
    }

    if (!agentConfig.name || agentConfig.name.trim() === '') {
      errors.push('Agent name is required');
    }

    if (!agentConfig.systemPrompt || agentConfig.systemPrompt.trim() === '') {
      errors.push('Agent description is required');
    }

    if (!Array.isArray(agentConfig.toolIds)) {
      errors.push('toolIds must be an array');
    } else if (agentConfig.toolIds.length === 0) {
      warnings.push('Agent has no tools configured');
    }

    // Validate tool IDs exist in registry and auto-remove invalid ones
    if (Array.isArray(agentConfig.toolIds)) {
      const toolsProviderService = this.requireToolsProviderService();
      const invalidToolIds: ToolId[] = [];
      const validToolIds: ToolId[] = [];

      for (const toolId of agentConfig.toolIds) {
        const tool = await toolsProviderService.getTool(toolId);
        if (!tool) {
          invalidToolIds.push(toolId);
        } else {
          validToolIds.push(toolId);
        }
      }

      if (invalidToolIds.length > 0) {
        console.warn(`⚠️ [AGENT-VALIDATION] Removing invalid tool IDs from agent ${agentConfig.id || 'unknown'}:`, invalidToolIds.join(', '));
        // Auto-fix by removing invalid tools
        agentConfig.toolIds = validToolIds;
        warnings.push(`Removed invalid tool IDs: ${invalidToolIds.join(', ')}`);
      }
    }

    if (agentConfig.startDirectory !== undefined) {
      if (typeof agentConfig.startDirectory !== 'string') {
        errors.push('startDirectory must be a string');
      } else if (agentConfig.startDirectory.trim() === '') {
        warnings.push('startDirectory is empty and will be ignored');
      }
    }

    // Validate toolIdToAgentSpecificToolContext configuration
    if (agentConfig.toolIdToAgentSpecificToolContext) {
      for (const [toolId, toolContext] of Object.entries(agentConfig.toolIdToAgentSpecificToolContext)) {
        if (!agentConfig.toolIds.includes(toolId as any)) {
          warnings.push(`toolIdToAgentSpecificToolContext contains tool '${toolId}' not in toolIds`);
        }

        if (toolContext) {
          // Validate custom description
          if (toolContext.customDescription && typeof toolContext.customDescription !== 'string') {
            errors.push(`toolIdToAgentSpecificToolContext.${toolId}.customDescription must be string`);
          }

          // Validate auto-execute setting
          if (toolContext.autoExecute !== undefined && typeof toolContext.autoExecute !== 'boolean') {
            errors.push(`toolIdToAgentSpecificToolContext.${toolId}.autoExecute must be boolean`);
          }

          // Validate security settings
          if (toolContext.securitySettings && typeof toolContext.securitySettings !== 'object') {
            errors.push(`toolIdToAgentSpecificToolContext.${toolId}.securitySettings must be object`);
          }
        }
      }
    }

    console.log('🔧 [AGENT-MANAGEMENT] Validated agent config:', {
      agentId: agentConfig.id,
      isValid: errors.length === 0,
      errorCount: errors.length,
      warningCount: warnings.length
    });

    return {
      isValid: errors.length === 0,
      errors,
      warnings
    };
  }

  // Get agent validation status
  async getAgentValidation(agentId: string): Promise<{
    isValid: boolean;
    errors: string[];
    warnings: string[];
  } | null> {
    const agent = await this.getAgent(agentId);
    if (!agent) {
      return null;
    }
    return this.validateAgentConfig(agent);
  }

  // Clone an existing agent
  async cloneAgent(sourceAgentId: string, newName: string, newDescription?: string): Promise<AgentConfig> {
    const sourceAgent = await this.getAgent(sourceAgentId);
    if (!sourceAgent) {
      throw new Error(`Source agent not found: ${sourceAgentId}`);
    }

    const clonedAgent = await this.createAgent({
      name: newName,
      systemPrompt: newDescription || `Cloned from ${sourceAgent.name}`,
      startDirectory: sourceAgent.startDirectory,
      toolIds: [...sourceAgent.toolIds], // Create a copy of the array
      toolIdToAgentSpecificToolContext: JSON.parse(JSON.stringify(sourceAgent.toolIdToAgentSpecificToolContext || {}))
    });

    console.log('🔧 [AGENT-MANAGEMENT] Cloned agent:', {
      sourceAgentId,
      newAgentId: clonedAgent.id,
      newName
    });

    return clonedAgent;
  }

  // Programmatic tool execution method for MCP and other non-Express use cases
  async executeToolForAgent(
    agentId: string,
    toolName: string,
    args: Record<string, any>,
    version?: string,
    sessionId?: string
  ): Promise<CallToolResult> {
    // Agent access validation
    const agentConfig = version
      ? await this.getAgentByVersion(agentId, version)
      : await this.getAgent(agentId);

    if (!agentConfig) {
      const versionInfo = version ? ` version ${version}` : '';
      throw new Error(`Agent${versionInfo} not found`);
    }

    // Tool access validation (bypass for root-agent)
    const hasAccess = agentConfig.toolIds.includes(toolName as ToolId) || agentId === 'root-agent';
    const toolsProviderService = this.requireToolsProviderService();
    const tool = await toolsProviderService.getTool(toolName);
    if (!hasAccess) {
      if (!tool) {
        throw new Error(`Tool ${toolName} does not exist`);
      }
      throw new Error(`Agent ${agentId} does not have access to tool: ${toolName}`);
    }

    if (!tool) {
      throw new Error(`Tool ${toolName} does not exist`);
    }

    // Use new executeTool method that extracts provider from tool ID
    return toolsProviderService.executeTool(
      toolName,  // toolName is now the full tool ID (e.g., "1p_open_browser")
      args,
      {
        agentId,
        sessionId,
      }
    );
  }

  // Streaming version of executeAgentTool for real-time updates
  async executeAgentToolStreaming(req: Request, res: Response) {
    try {
      const { agentId } = req.params;
      const { toolName, arguments: args } = req.body;
      const sessionIdFromMeta = typeof req.body?._meta?.sessionId === 'string' ? req.body._meta.sessionId : undefined;
      const sessionIdFromBody = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
      const sessionIdFromContext = typeof req.body?.context?.sessionId === 'string' ? req.body.context.sessionId : undefined;
      const requestSessionId = sessionIdFromMeta || sessionIdFromBody || sessionIdFromContext;
      const requestToolContext = this.extractToolContext({
        toolContext: req.body?.toolContext,
        securitySettings: req.body?.securitySettings,
      });

      if (!toolName) {
        res.status(400).json({ error: 'toolName is required' });
        return;
      }

      // Look up agent tools from the agent management service with DEFAULT_AGENTS fallback
      const agentConfig = await this.getAgent(agentId);
      if (!agentConfig) {
        res.status(404).json({ error: 'Agent not found' });
        return;
      }

      const toolsProviderService = this.requireToolsProviderService();
      const agenttoolIds = agentConfig.toolIds;

      // Check if tool is in agent's static configuration (bypass for root-agent)
      const hasStaticAccess = agenttoolIds.includes(toolName) || agentId === 'root-agent';

      // If not in static config, check if it's a dynamically loaded tool that the agent should have access to
      const toolExists = await toolsProviderService.getTool(toolName);

      if (!hasStaticAccess && !toolExists) {
        res.status(403).json({
          error: `Agent ${agentId} does not have access to tool: ${toolName}`,
          availableTools: agenttoolIds,
        });
        return;
      }

      // For dynamically loaded tools, agent must have explicit access
      if (!hasStaticAccess && toolExists) {
        res.status(403).json({
          error: `Agent ${agentId} does not have access to tool: ${toolName}`,
          availableTools: agenttoolIds,
        });
        return;
      }

      // Set up Server-Sent Events streaming
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Cache-Control',
      });

      try {
        // Execute the tool without streaming support using typed method
        const tool = await toolsProviderService.getTool(toolName);
        if (!tool) {
          throw new Error(`Tool ${toolName} does not exist`);
        }

        const result = await toolsProviderService.executeTool(
          toolName,  // Use toolName which is the full tool ID
          args,
          {
            agentId,
            toolContext: requestToolContext,
            sessionId: requestSessionId
          }
        );

        const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);

        // Send only the final result
        const event = JSON.stringify({ type: 'result', data: result, timestamp: Date.now() });
        res.write(`data: ${event}\n\n`);

      } catch (toolError: any) {
        console.error(`Tool execution error for ${toolName}:`, toolError);
        const event = JSON.stringify({
          type: 'error',
          data: {
            error: toolError.message || 'Tool execution failed',
            stack: toolError.stack
          },
          timestamp: Date.now()
        });
        res.write(`data: ${event}\n\n`);
      } finally {
        res.end();
      }

    } catch (error: any) {
      console.error('Stream setup error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to start tool execution stream' });
      }
    }
  }

  async executeAgentTool(req: Request, res: Response) {
    try {
      const { agentId } = req.params;

      // Parse MCP-compliant request body
      const { params } = req.body as any; // CallToolRequest has params structure

      // Handle case where params might be undefined
      if (!params) {
        return res.status(400).json({
          error: 'Invalid request format: params is required in MCP format'
        });
      }

      const { name: toolName, arguments: args = {} } = params;
      const { _meta = {} } = req.body as any;
      const stream = _meta.stream === true;
      const progressToken = _meta.progressToken; // MCP progress token for notifications
      const requestToolContext = this.extractToolContext(_meta);
      const sessionIdFromMeta = typeof _meta.sessionId === 'string' ? _meta.sessionId : undefined;
      const sessionIdFromParamsContext = typeof params?.context?.sessionId === 'string' ? params.context.sessionId : undefined;
      const sessionIdFromBodyContext = typeof (req.body as any)?.context?.sessionId === 'string' ? (req.body as any).context.sessionId : undefined;
      const requestSessionId = sessionIdFromMeta || sessionIdFromParamsContext || sessionIdFromBodyContext;

      if (!toolName) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32602,
            message: 'Tool name is required'
          }
        };
        res.status(400).json(errorResponse);
        return;
      }

      // Handle versioned agent lookup
      const requestedVersion = _meta.agentVersion;
      const agentConfig = requestedVersion
        ? await this.getAgentByVersion(agentId, String(requestedVersion))
        : await this.getAgent(agentId);

      if (!agentConfig) {
        const versionInfo = requestedVersion ? ` version ${requestedVersion}` : '';
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32001,
            message: `Agent${versionInfo} not found`
          }
        };
        res.status(404).json(errorResponse);
        return;
      }

      const toolsProviderService = this.requireToolsProviderService();
      const agenttoolIds = agentConfig.toolIds;

      // Resolve the tool name to get the actual tool
      const tool = await toolsProviderService.findTool(toolName);

      if (!tool) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32000,
            message: `Tool not found: ${toolName}`
          }
        };
        res.status(404).json(errorResponse);
        return;
      }

      // Use the tool's stable ID (the id field) to check agent access
      const stableId = tool.id;

      // Check if tool is in agent's static configuration (bypass for root-agent)
      const hasStaticAccess = agenttoolIds.includes(stableId as ToolId) || agentId === 'root-agent';

      if (!hasStaticAccess) {
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32003,
            message: `Agent ${agentId} does not have access to tool: ${toolName} (stable ID: ${stableId})`,
            data: { availableTools: agenttoolIds }
          }
        };
        res.status(403).json(errorResponse);
        return;
      }

      if (stream) {
        // Set up Server-Sent Events streaming response
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Cache-Control',
        });

        try {
          // Execute tool with streaming callback using typed method
          const tool = await toolsProviderService.findTool(toolName);
          if (!tool) {
            throw new Error(`Tool ${toolName} does not exist`);
          }

          const result = await toolsProviderService.executeTool(
            toolName,  // Use toolName which is the full tool ID
            args,
            {
              agentId,
              toolContext: requestToolContext,
              sessionId: requestSessionId,
              streamUpdate: (type: string, data: any) => {
                // Send MCP JSON-RPC progress notifications
                if (progressToken) {
                  const progressNotification = {
                    jsonrpc: '2.0',
                    method: 'notifications/progress',
                    params: {
                      progressToken,
                      progress: data.progress || ((data.completedFiles || 0) / (data.totalFiles || 1)) * 100,
                      total: data.totalFiles || 100,
                      message: data.status || data.message || `${type}: Processing...`
                    }
                  };
                  res.write(`data: ${JSON.stringify(progressNotification)}\n\n`);
                }
              }
            }
          );

          // Result should already be in MCP format
          const mcpResult: CallToolResult = result;

          const finalResponse: JSONRPCResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            result: mcpResult
          };

          // Send final JSON-RPC response in SSE format
          res.write(`data: ${JSON.stringify(finalResponse)}\n\n`);
          res.end();

        } catch (error: any) {
          const errorResponse = {
            jsonrpc: '2.0',
            id: req.body.id || null,
            error: {
              code: -32000,
              message: error.message || 'Tool execution failed'
            }
          };
          // Send final JSON-RPC error response in SSE format
          res.write(`data: ${JSON.stringify(errorResponse)}\n\n`);
          res.end();
        }
      } else {
        // Non-streaming execution using typed method
        const tool = await toolsProviderService.findTool(toolName);
        if (!tool) {
          throw new Error(`Tool ${toolName} does not exist`);
        }

        const result = await toolsProviderService.executeTool(
          toolName,  // Use toolName which is the full tool ID
          args,
          {
            agentId,
            toolContext: requestToolContext,
            sessionId: requestSessionId
          }
        );

        const resultSizeKB = Math.round(JSON.stringify(result || {}).length / 1024);

        // Result should already be in MCP format
        const mcpResult: CallToolResult = result;

        // Log tool execution to filesystem using session ID to construct path
        const sessionPathFromMeta = _meta?.sessionPath;

        // Construct session path from session ID if not provided
        let sessionPath = sessionPathFromMeta;
        if (!sessionPath && requestSessionId) {
          const agentSessionsPath = path.join(os.homedir(), '.aglit-ai', 'agents', agentId, 'sessions');
          sessionPath = path.join(agentSessionsPath, requestSessionId);
        }

        console.log(`🔍 [AgentManagementService] Tool execution logging:`, {
          toolName,
          hasMeta: !!_meta,
          requestSessionId,
          sessionPath,
          willLog: !!sessionPath
        });
        await this.logToolExecution(agentId, toolName, args, mcpResult, sessionPath);

        // updatedContext handling removed - no longer needed in _meta response

        const response: JSONRPCResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          result: mcpResult
        };

        res.json(response);
      }

    } catch (error: any) {
      console.error('Execute tool error:', error);

      // Check if this is a SCOPE_REQUIRED error and preserve the OAuth details
      if (
        error instanceof Error &&
        error.message === 'SCOPE_REQUIRED' &&
        (error as any).scopeError
      ) {
        const scopeError = (error as any).scopeError;
        const errorResponse = {
          jsonrpc: '2.0',
          id: req.body.id || null,
          error: {
            code: -32004,
            message: 'Authentication required',
            data: {
              requiredScope: scopeError.requiredScope,
              providerId: scopeError.providerId,
              authUrl: scopeError.authUrl
            }
          }
        };
        res.status(200).json(errorResponse);
        return;
      }

      const errorResponse = {
        jsonrpc: '2.0',
        id: req.body.id || null,
        error: {
          code: -32000,
          message: error instanceof Error ? error.message : 'Failed to execute tool'
        }
      };
      res.status(500).json(errorResponse);
    }
  }

  async listAgents(req: Request, res: Response) {
    try {
      const { userId } = req.params;
      // Get all available agents from the default agents configuration
      const allAgents = await this.getAllAgents();

      // Map to the expected format for the frontend
      const agents = allAgents.map(agent => ({
        id: agent.id,
        name: agent.name || agent.id,
        userId,
        systemPrompt: agent.systemPrompt,
        tools: agent.toolIds || []
      }));

      res.json({ agents });
    } catch (error) {
      console.error('List agents error:', error);
      res.status(500).json({ error: 'Failed to list agents' });
    }
  }

  /**
   * Log tool execution to filesystem for session history reconstruction
   */
  private async logToolExecution(
    agentId: string,
    toolName: string,
    args: any,
    result: any,
    sessionPath: string
  ): Promise<void> {
    try {
      // Session path is required for logging
      if (!sessionPath) {
        console.warn('⚠️ [AgentManagementService] Cannot log tool execution: no session path');
        return;
      }

      const fs = require('fs');
      const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');

      // Extract result content
      let resultContent = '';
      if (result && result.content && Array.isArray(result.content)) {
        // MCP format response with content array
        resultContent = result.content
          .map((item: any) => item.text || JSON.stringify(item))
          .join('\n');
      } else if (typeof result === 'string') {
        resultContent = result;
      } else {
        resultContent = JSON.stringify(result, null, 2);
      }

      // Create log entry matching conversation.jsonl format (same as Bash tools)
      const toolLogEntry = {
        role: 'tool',
        tool_name: toolName,
        tool_use_id: `mcp-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`,
        content: resultContent,
        arguments: args,
        is_error: result?.isError || false,
        timestamp: new Date().toISOString(),
        metadata: {
          provider: 'mcp',
          agentId: agentId,
          mode: 'one-shot'
        }
      };

      // Append to conversation.jsonl
      fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
      console.log(`📝 [AgentManagementService] Logged MCP tool to conversation.jsonl: ${toolName}`);

      // Also write to tool-use directory for real-time file watcher detection
      // (Codex CLI doesn't emit MCP tool events in JSON stream, so we need file watching)
      const toolUseDir = path.join(sessionPath, 'tool-use');
      if (!fs.existsSync(toolUseDir)) {
        fs.mkdirSync(toolUseDir, { recursive: true });
      }

      const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\.\d+Z$/, 'Z');
      const toolFileName = `${timestamp}_${toolLogEntry.tool_use_id}.json`;
      const toolFilePath = path.join(toolUseDir, toolFileName);

      const toolFileData = {
        request: {
          toolName: toolName,
          arguments: args
        },
        response: resultContent,
        isError: result?.isError || false,
        timestamp: new Date().toISOString(),
        metadata: toolLogEntry.metadata
      };

      fs.writeFileSync(toolFilePath, JSON.stringify(toolFileData, null, 2), 'utf-8');
      console.log(`📝 [AgentManagementService] Logged MCP tool to tool-use: ${toolFileName}`);
    } catch (error) {
      // Don't throw - logging failures shouldn't break tool execution
      console.warn('⚠️ [AgentManagementService] Failed to log tool execution:', error);
    }
  }
}
