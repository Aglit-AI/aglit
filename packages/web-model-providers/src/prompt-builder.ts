import type { ToolDefinition, ToolResult } from './types';

const TOOL_LIMIT = 40;

const formatToolList = (tools: ToolDefinition[]): string => {
  if (!tools.length) {
    return 'No tools available.';
  }

  const limited = tools.slice(0, TOOL_LIMIT);
  const lines = limited.map(tool => {
    const description = tool.description ? ` - ${tool.description}` : '';
    return `- ${tool.name}${description}`;
  });
  const overflow = tools.length > TOOL_LIMIT ? `\n- ...and ${tools.length - TOOL_LIMIT} more` : '';
  return `${lines.join('\n')}${overflow}`;
};

export const buildInitialPrompt = (params: {
  userPrompt: string;
  tools: ToolDefinition[];
}): string => {
  const toolList = formatToolList(params.tools);

  return [
    'You are an AI assistant using Aglit MCP tools.',
    'When you need to call tools, respond ONLY with JSON in this shape:',
    '{"tool_calls":[{"name":"tool_name","arguments":{"x_aglit_ai_tool_reason":"..."}}]}',
    'When you are done, respond ONLY with JSON: {"final":"..."}',
    'Available tools:',
    toolList,
    'User request:',
    params.userPrompt,
  ].join('\n');
};

export const buildToolResultPrompt = (params: { toolResults: ToolResult[] }): string => {
  const results = params.toolResults.map(result => ({
    name: result.name,
    isError: result.isError === true,
    result: result.result,
  }));

  return [
    'Tool results are available below.',
    'If you need more tools, respond with JSON tool_calls only.',
    'Otherwise respond with JSON: {"final":"..."}.',
    JSON.stringify(results, null, 2),
  ].join('\n');
};
