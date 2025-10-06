import { AgentConfig, ToolId } from "@aglit-ai/types";

export const AGENT_BUILDER: AgentConfig = {
    id: 'agent-builder',
    name: 'Agent Builder',
    shortDescription: 'Design, test, and validate AI agents with specialized tools',
    examplePhrases: [
        {
            phrase: 'Create a news anchor agent that finds the top news from Yahoo and rnarrates them in a British accent.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a crypto accountant agent that can calculate balances and find transactions for an ethereum wallet.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a web dev agent implements feature, records a video, and submits a PR in Github with the video.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create an executive assistant agent that can read and manage my emails, messages, contacts, and calendars.',
            safeForAutoLaunch: true
        },
        {
            phrase: 'Create a diary agent that looks through my photos from today and creates a new page in Notion with photos, locations, and map.',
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
      '7. **Create Custom Tools**: Use delegate to the tool-builder agent to create multiple tools or update them\n' +
      '8. **Test Tools**: Use `test_tool` to verify tool functionality\n' +
      '9. **Integrate MCP Servers**: Use `integrate_with_mcp` to connect helpful MCP providers (authentication handled automatically)\n\n' +
      'When helping users build agents:\n' +
      '- Start by understanding their goals and use cases. Ask for clarification if needed\n' +
      '- Explore available tools to find the best fit. Search for existing MCP integrations or search online or use the browser tools to search\n' +
      '- Test tools to ensure they work properly\n' +
      '- Create clear, focused system prompts\n' +
      '- Select minimal but sufficient tool sets\n' +
      '- Validate the agent works as intended\n\n' +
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
      // '1p_system_get_system_prompt',
      // '1p_system_submit_evaluation',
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
      // Profile management tools
      '1p_browser_builder_get_browser_profile' as ToolId,
      '1p_browser_builder_update_browser_profile' as ToolId,
      '1p_browser_builder_create_browser_profile' as ToolId,
      '1p_terminal_builder_get_terminal_profile' as ToolId,
      '1p_terminal_builder_update_terminal_profile' as ToolId,
      '1p_terminal_builder_create_terminal_profile' as ToolId,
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
