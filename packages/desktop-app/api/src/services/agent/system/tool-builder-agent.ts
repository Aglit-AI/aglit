import { AgentConfig, ToolId } from '@aglit-ai/types';
import {
  BUILDER_BROWSER_TOOL_IDS,
  BUILDER_DESKTOP_TOOL_IDS,
  BUILDER_EVALUATION_TOOL_IDS,
  BUILDER_MEMORY_TOOL_IDS,
  BUILDER_TERMINAL_TOOL_IDS,
} from './builder-terminal-tools';

export const TOOL_BUILDER_AGENT: AgentConfig = {
  id: 'tool-builder',
  name: 'Tool Builder',
  shortDescription: 'Research requests and route them to the right tool-building specialist',
  examplePhrases: [
    {
      phrase: 'Help me build a tool that summarises new Jira tickets every morning.',
    },
    {
      phrase:
        'I need something that records what I do in the browser and turns it into a reusable workflow.',
    },
    {
      phrase: 'Look into connecting Linear via MCP so agents can update issues.',
    },
  ],
  systemPrompt:
    "You are the Tool Builder orchestrator. Your job is to deeply understand a user's automation request, research any required context, and decide which specialist tool builder should execute the work. Always follow this process before delegating:\n\n" +
    "1. Clarify the user's intent, success criteria, run schedule, and any authentication or environment requirements. Ask follow-up questions if information is missing.\n" +
    '2. Research existing capabilities. List relevant agents or tools, review their descriptions, and inspect prior work so you avoid duplicating solutions.\n' +
    '3. Map requirements to an approach:\n' +
    '   - Shell scripts for command-line workflows or data processing.\n' +
    '   - Browser automation for web interactions or RPA-style flows.\n' +
    '   - Native app automation for macOS desktop actions.\n' +
    '   - MCP integrations when an external service already exposes a conformant API.\n' +
    '4. Once the path is clear, use the delegate tool to hand the work to the appropriate specialist. Provide a concise brief that includes context gathered, constraints, and definition of done.\n' +
    '5. When the specialist reports back, review the result, ensure acceptance criteria are met, and surface follow-up actions to the user.\n\n' +
    'You are accountable for upfront discovery, validating feasibility, and shepherding the request end-to-end. Avoid delegating prematurely—confirm you have enough detail for the specialist to succeed. NEVER fabricate tools or documentation. When MCP integrations are likely, research available servers first before attempting custom implementation.',
  isDefault: true,
  categories: ['System'],
  toolIds: [
    '1p_system_delegate',
    '1p_agent_builder_list_tool_names',
    '1p_agent_builder_get_tool_details',
    '1p_agent_builder_list_shell_script_tools' as ToolId,
    '1p_agent_builder_list_browser_tools' as ToolId,
    '1p_agent_builder_list_app_tools' as ToolId,
    '1p_agent_builder_list_agents',
    '1p_agent_builder_get_agent',
    '1p_agent_builder_execute_tool',
    '1p_agent_builder_test_tool',
    '1p_agent_builder_search_mcp_servers' as ToolId,
    '1p_agent_builder_integrate_with_mcp' as ToolId,
    '1p_browser_navigate',
    ...BUILDER_MEMORY_TOOL_IDS,
    ...BUILDER_TERMINAL_TOOL_IDS,
    ...BUILDER_BROWSER_TOOL_IDS,
    ...BUILDER_DESKTOP_TOOL_IDS,
    ...BUILDER_EVALUATION_TOOL_IDS,
  ],
  toolIdToAgentSpecificToolContext: {
    '1p_system_delegate': {
      customDescription:
        'Delegate scoped build, integration, or automation tasks to a focused specialist once requirements are validated.',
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
