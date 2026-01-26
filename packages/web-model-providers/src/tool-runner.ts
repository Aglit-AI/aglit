import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const extractTextContent = (result: unknown): string | null => {
  if (!result || typeof result !== 'object') return null;
  const content = Array.isArray((result as any).content) ? (result as any).content : [];
  const first = content.find((entry: any) => entry.type === 'text') as
    | { text?: string }
    | undefined;
  if (!first?.text) return null;
  return first.text.trim();
};

export const parseToolResultPayload = (result: unknown): unknown => {
  const text = extractTextContent(result);
  if (!text) return result;
  const sanitized = text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
  try {
    return JSON.parse(sanitized);
  } catch {
    return sanitized;
  }
};

const ensureToolReason = (args: Record<string, unknown>, reason: string) => {
  if (!args.x_aglit_ai_tool_reason) {
    args.x_aglit_ai_tool_reason = reason;
  }
};

export const callTool = async (
  client: Client,
  name: string,
  args: Record<string, unknown>,
  reason: string
): Promise<{ result: CallToolResult | unknown; parsed: unknown }> => {
  const finalArgs = { ...args };
  ensureToolReason(finalArgs, reason);
  const result = (await client.callTool({ name, arguments: finalArgs })) as CallToolResult;
  return { result, parsed: parseToolResultPayload(result) };
};

export const invokeCustomTool = async (
  client: Client,
  toolId: string,
  payload: Record<string, unknown>,
  reason: string
): Promise<{ raw: CallToolResult | unknown; parsed: any } | null> => {
  const { result, parsed } = await callTool(
    client,
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: toolId,
      payload,
    },
    reason
  );
  if (!parsed || typeof parsed !== 'object') {
    return { raw: result, parsed };
  }
  return { raw: result, parsed };
};

export const executeBrowserScript = async (
  client: Client,
  windowId: string,
  code: string,
  reason: string
): Promise<{ raw: CallToolResult | unknown; parsed: unknown } | null> => {
  const { result, parsed } = await callTool(
    client,
    'p1_browser',
    { action: 'execute_javascript', windowId, code },
    reason
  );
  return { raw: result, parsed };
};
