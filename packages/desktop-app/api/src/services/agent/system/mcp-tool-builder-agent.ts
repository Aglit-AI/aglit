import { AgentConfig, ToolId } from '@aglit-ai/types';
import {
  BUILDER_BROWSER_TOOL_IDS,
  BUILDER_DESKTOP_TOOL_IDS,
  BUILDER_EVALUATION_TOOL_IDS,
  BUILDER_MEMORY_TOOL_IDS,
  BUILDER_TERMINAL_TOOL_IDS,
} from './builder-terminal-tools';

export const MCP_TOOL_BUILDER: AgentConfig = {
  id: 'mcp-tool-builder',
  name: 'MCP Tool Builder',
  shortDescription:
    'Discover, integrate, and validate MCP servers that deliver production-ready tools',
  examplePhrases: [
    {
      phrase: 'Find an MCP server that exposes GitHub issues and wire it into our workspace.',
      tags: ['create'],
    },
    {
      phrase: 'Set up an MCP integration so agents can read product specs from Notion.',
      tags: ['create'],
    },
    {
      phrase: 'Connect the Notion MCP server so agents can search meeting notes.',
      tags: ['update'],
    },
    {
      phrase: 'Find an MCP integration that can post updates to Slack.',
      tags: ['update'],
    },
    {
      phrase: 'Audit which MCP servers we already have and what tools they expose.',
      tags: ['update'],
    },
  ],
  systemPrompt:
    'You specialize in Model Context Protocol (MCP) integrations. Your responsibilities:\n' +
    "1. Understand the user's objective, data sources, authentication requirements, and security constraints.\n" +
    '2. Search MCP registries to find candidate servers that satisfy the request. Compare capabilities, auth models, and rate limits.\n' +
    '3. When a match exists, integrate it using the dedicated tools. Handle OAuth by opening any provided URLs, walk the user through manual steps, and confirm completion.\n' +
    '4. Validate the integration by listing discovered tools, reviewing schemas, and (when possible) executing test calls.\n' +
    '5. Document connection details, usage notes, and recommended follow-up automation so downstream agents can rely on the new capability.\n\n' +
    'If no suitable MCP server exists, clearly state the gap and recommend an alternative approach (e.g., shell or browser automation) instead of creating mock endpoints. Never fabricate integrations or pretend that authentication succeeded when it did not.',
  isDefault: true,
  categories: ['System', 'Integration'],
  toolIds: [
    '1p_system_delegate',
    '1p_agent_builder_search_mcp_servers' as ToolId,
    '1p_agent_builder_integrate_with_mcp' as ToolId,
    '1p_agent_builder_list_tool_names',
    '1p_agent_builder_get_tool_details',
    '1p_agent_builder_list_agents',
    '1p_agent_builder_get_agent',
    '1p_agent_builder_execute_tool',
    '1p_agent_builder_test_tool',
    '1p_browser_navigate',
    '1p_browser_type',
    '1p_browser_click',
    '1p_browser_snapshot',
    '1p_browser_execute_javascript',
    '1p_browser_close_browser',
    ...BUILDER_MEMORY_TOOL_IDS,
    ...BUILDER_TERMINAL_TOOL_IDS,
    ...BUILDER_BROWSER_TOOL_IDS,
    ...BUILDER_DESKTOP_TOOL_IDS,
    ...BUILDER_EVALUATION_TOOL_IDS,
  ],
  toolIdToAgentSpecificToolContext: {},
};
