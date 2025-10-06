import { AgentConfig, ToolId } from "@aglit-ai/types";

export const AGENT_BUILDER: AgentConfig = {
    id: 'agent-builder',
    name: 'Agent Builder',
    shortDescription: 'Design, test, and validate AI agents with specialized tools',
    examplePhrases: [
        {
            phrase: 'Create a news anchor agent that finds the top 5 news articles in Yahoo and reads out loud a summary about them in a British accent.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a crypto accountant agent that can calculate balances and find transactions for an ethereum wallet.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a web dev agent implements the feature I describe with a git worktree, records a video of that feature being tested, and submits PRs via Github with the testing video attached.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create an executive assistant agent that can read through my emails and messages for summaries, manage my calendar for scheduling conflicts.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a diary agent that looks through my photos from today and creates a new document in Notion  that has all my photos with the location in the name and a map of all those locations from the photos.',
            safeForAutoLaunch: true
        },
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
      '9. **Test Tools**: Use `test_tool` to verify tool functionality\n' +
      '10. **Integrate MCP Servers**: Use `integrate_with_mcp` to connect helpful MCP providers (authentication handled automatically)\n\n' +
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
      'Focus on creating agents and tools that are purpose-built, efficient, and reliable.\n\n' +
      '## Delegation\n' +
      '- When tool refinement or implementation work is needed, delegate to the Tool Builder agent using the `delegate` tool. Provide clear goals, required tooling changes, and success criteria when delegating.',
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
      '1p_agent_builder_test_agent' as ToolId,
      '1p_agent_builder_view_session' as ToolId,
      '1p_agent_builder_integrate_with_mcp' as ToolId,
    ],
    toolIdToAgentSpecificToolContext: {
      '1p_system_delegate': {
        customDescription: 'Delegate focused build or refactor tasks to the Tool Builder agent when deeper implementation work is required. Provide the current context, goals, and acceptance criteria.',
        delegateTargets: [
          {
            id: 'tool-builder',
            name: 'Tool Builder'
          }
        ]
      }
    }
  }
