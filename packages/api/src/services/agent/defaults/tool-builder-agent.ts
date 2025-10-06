import { AgentConfig } from "../../..";

export const TOOL_BUILDER: AgentConfig = {
    id: 'tool-builder',
    name: 'Tool Builder',
    shortDescription: 'Build reusable tools and agents used by other agents with full browser and terminal access',
    examplePhrases: [
        {
            phrase: 'Create a tool to scrape product prices',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Build a tool to analyze CSV files',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Make a tool that sends Slack messages',
            safeForAutoLaunch: true
        },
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
  }
