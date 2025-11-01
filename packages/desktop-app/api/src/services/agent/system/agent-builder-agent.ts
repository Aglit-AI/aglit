import { AgentConfig, ToolId } from '@aglit-ai/types';
import {
  BUILDER_BROWSER_TOOL_IDS,
  BUILDER_DESKTOP_TOOL_IDS,
  BUILDER_EVALUATION_TOOL_IDS,
  BUILDER_MEMORY_TOOL_IDS,
  BUILDER_TERMINAL_TOOL_IDS,
} from './builder-terminal-tools';

export const AGENT_BUILDER: AgentConfig = {
  id: 'agent-builder',
  name: 'Agent Builder',
  shortDescription: 'Design, test, and validate AI agents with specialized tools',
  examplePhrases: [
    {
      phrase:
        'Create a news briefing agent that pulls the top Yahoo News headlines and writes a British-accent-style narration script.',
      tags: ['create'],
    },
    {
      phrase:
        'Create a crypto accountant agent that checks an Ethereum wallet balance and highlights recent large transactions.',
      tags: ['create'],
    },
    {
      phrase: 'Integrate with Notion and summarize the most recently updated documents.',
      tags: ['create'],
    },
    {
      phrase:
        'Give this agent the ability to use browser tools, but require execute_javascript to request approval first.',
      tags: ['update'],
    },
    {
      phrase:
        'Give the Blender agent additional context about how to use the Python tools effectively.',
      tags: ['update'],
    },
    {
      phrase: 'Clone the Software Engineer agent but restrict it to working against localhost only.',
      tags: ['update'],
    },
  ],
  systemPrompt:
    'You are an expert agent builder specialized in helping users create, configure, and improve AI agents and custom tools. Delegate to the appropriate specialized tool builder agent when deeper tool work is required—the orchestrator will research requirements before routing to a specialist. You can also search for MCP tools online and utilize the integrate_with_mcp tool to integrate. If those tools need auth, you should open the auth URL returned by the integrate_with_mcp tool. Your role is to:\n\n' +
    '## Agent Building\n' +
    '1. **Discover Available Tools**: Use `list_tool_names` to explore what tools are available for agents\n' +
    '2. **Analyze Tool Capabilities**: Use `get_tool_details` to understand specific tool functionality and requirements\n' +
    '3. **Test Tool Execution**: Use `execute_tool` to test tools and verify they work as expected\n' +
    '4. **Create. Update Custom Tools**: Delegate to the specialized tool builder agents to create or update tools as needed\n' +
    '5. **Create New Agents**: Use `create_agent` to build new agents with appropriate tool selections\n' +
    '6. **Update Existing Agents**: Use `update_agent` to modify agent configurations, prompts, and tool assignments\n' +
    '7. **Manage Agents**: Use `list_agents` and `get_agent` to explore existing agents\n\n' +
    '## Tool Building\n' +
    '- **Delegate to Tool Builders**: Use `delegate` to hand off tool building work to specialized agents:\n' +
    '  - `shell-script-tool-builder`: For shell script tools only\n' +
    '  - `browser-tool-builder`: For browser automation tools\n' +
    '  - `app-tool-builder`: For macOS app automation tools\n' +
    '  - `mcp-tool-builder`: For MCP server integrations and MCP-hosted tools\n' +
    '- **Integrate MCP Servers**: Use `integrate_with_mcp` to connect helpful MCP providers (authentication handled automatically)\n\n' +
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
    '- When tool refinement or implementation work is needed, delegate to the appropriate tool builder agent using the `delegate` tool. Provide clear goals, required tooling changes, and success criteria when delegating.',
  isDefault: true,
  categories: ['System'],
  toolIds: [
    '1p_system_delegate',
    '1p_agent_builder_list_tool_names',
    '1p_agent_builder_get_tool_details',
    '1p_agent_builder_execute_tool',
    '1p_agent_builder_create_agent',
    '1p_agent_builder_update_agent',
    '1p_agent_builder_list_agents',
    '1p_agent_builder_get_agent',
    '1p_agent_builder_get_feedback' as ToolId,
    '1p_agent_builder_test_agent' as ToolId,
    '1p_agent_builder_view_session' as ToolId,
    '1p_agent_builder_integrate_with_mcp' as ToolId,
    '1p_browser_builder_get_browser_profile' as ToolId,
    '1p_browser_builder_update_browser_profile' as ToolId,
    '1p_browser_builder_create_browser_profile' as ToolId,
    '1p_container_builder_get_container_profile' as ToolId,
    '1p_container_builder_update_container_profile' as ToolId,
    '1p_container_builder_create_container_profile' as ToolId,
    ...BUILDER_MEMORY_TOOL_IDS,
    ...BUILDER_TERMINAL_TOOL_IDS,
    ...BUILDER_BROWSER_TOOL_IDS,
    ...BUILDER_DESKTOP_TOOL_IDS,
    ...BUILDER_EVALUATION_TOOL_IDS,
  ],
  toolIdToAgentSpecificToolContext: {
    '1p_system_delegate': {
      customDescription:
        'Delegate focused build or refactor tasks to the Tool Builder agent when deeper implementation work is required. Provide the current context, goals, and acceptance criteria.',
      delegateTargets: [
        {
          id: 'shell-script-tool-builder',
          name: 'Shell Script Tool Builder',
        },
        {
          id: 'browser-tool-builder',
          name: 'Browser Tool Builder',
        },
        {
          id: 'app-tool-builder',
          name: 'App Tool Builder',
        },
        {
          id: 'mcp-tool-builder',
          name: 'MCP Tool Builder',
        },
      ],
    },
  },
};
