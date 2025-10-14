import { MCPTool } from '../types/toolTypes';

export const PROVIDER_NATIVE_TOOL_ID = 'provider_native_tools';
export const PROVIDER_NATIVE_TOOL_PROVIDER_ID = 'aglit-provider-native';

export const PROVIDER_NATIVE_TOOL: MCPTool = {
  id: PROVIDER_NATIVE_TOOL_ID,
  name: 'provider_native_tools',
  displayName: 'Provider Native Tools',
  description:
    "Enable built-in provider tools such as Claude's Computer Control or Codex native commands. Disable this to restrict the agent to Aglit MCP tools only.",
  shortDescription: 'Use provider-built defaults like Claude Computer Use or Codex native tools.',
  providerId: PROVIDER_NATIVE_TOOL_PROVIDER_ID,
  categories: ['Meta'],
  tags: ['meta'],
};
