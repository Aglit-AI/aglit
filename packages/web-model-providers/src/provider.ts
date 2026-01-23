import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { connectMcp } from './mcp-client';
import { buildInitialPrompt, buildToolResultPrompt } from './prompt-builder';
import { resolveProviderConfig } from './provider-config';
import { parseToolCallsFromText } from './tool-call-parser';
import { callTool } from './tool-runner';
import { sendPrompt, waitForResponse } from './web-automation';
import type { ChatStreamEvent, CreateChatRequest, ToolResult } from './types';

const DEFAULT_MAX_TURNS = 3;
const DEFAULT_RESPONSE_TIMEOUT_MS = 60000;

const toolReason = (name: string) => `SPI web provider: ${name}`;
const parseFakeResponses = (): string[] | null => {
  const raw =
    process.env.WEB_MODEL_FAKE_RESPONSES?.trim() || process.env.WEB_MODEL_FAKE_RESPONSE?.trim();
  if (!raw) return null;
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(entry => String(entry));
      }
    } catch {
      return null;
    }
  }
  return [raw];
};

const resolveBrowserProfileId = (request: CreateChatRequest): string | undefined => {
  const candidate = request.browserProfileId || process.env.WEB_MODEL_BROWSER_PROFILE_ID;
  if (!candidate) return undefined;
  const trimmed = candidate.trim();
  return trimmed ? trimmed : undefined;
};

const withImageHint = (request: CreateChatRequest): string => {
  if (!request.imageAttachment) return request.prompt;
  const attachment = request.imageAttachment;
  const location = attachment.url || attachment.path || '';
  if (!location) return request.prompt;
  const description = attachment.prompt ? ` (${attachment.prompt})` : '';
  return `${request.prompt}\n\nImage attachment: ${location}${description}`;
};

const resolveResponseText = async (params: {
  client: Client;
  providerId: string;
  prompt: string;
  windowId?: string;
  newChat: boolean;
  responseTimeoutMs: number;
  browserProfileId?: string;
}): Promise<{ text?: string; windowId?: string; error?: string }> => {
  const provider = resolveProviderConfig(params.providerId);
  const sendResult = await sendPrompt({
    client: params.client,
    provider,
    prompt: params.prompt,
    windowId: params.windowId,
    newChat: params.newChat,
    responseTimeoutMs: params.responseTimeoutMs,
    browserProfileId: params.browserProfileId,
  });

  const windowId = sendResult.windowId;
  if (sendResult.responseText) {
    return { text: sendResult.responseText, windowId };
  }

  if (!windowId) {
    return { error: 'Browser windowId missing after prompt send.' };
  }

  const response = await waitForResponse({
    client: params.client,
    provider,
    windowId,
    timeoutMs: params.responseTimeoutMs,
    ignoreText: params.prompt,
  });

  return { text: response.text, error: response.error, windowId };
};

const runToolCalls = async (
  client: Client,
  toolCalls: { name: string; arguments?: Record<string, unknown> }[]
): Promise<ToolResult[]> => {
  const results: ToolResult[] = [];
  for (const call of toolCalls) {
    const args = call.arguments ? { ...call.arguments } : {};
    const { result, parsed } = await callTool(client, call.name, args, toolReason(call.name));
    const isError = Boolean((result as { isError?: boolean } | null)?.isError);
    results.push({ name: call.name, result: parsed, isError });
  }
  return results;
};

export async function* createChat(
  request: CreateChatRequest,
  providerOverride?: string
): AsyncIterable<ChatStreamEvent> {
  const provider = resolveProviderConfig(providerOverride ?? request.providerId);
  const maxTurns = Number.parseInt(process.env.WEB_MODEL_MAX_TURNS || '', 10) || DEFAULT_MAX_TURNS;
  const responseTimeoutMs =
    Number.parseInt(process.env.WEB_MODEL_RESPONSE_TIMEOUT_MS || '', 10) ||
    DEFAULT_RESPONSE_TIMEOUT_MS;
  const fakeResponses = parseFakeResponses();
  const useFakeResponses = Array.isArray(fakeResponses) && fakeResponses.length > 0;
  const browserProfileId = resolveBrowserProfileId(request);

  const handle = await connectMcp(request);
  if (!handle) {
    yield { type: 'thought', text: 'MCP connection details missing; cannot call tools.' };
    return;
  }

  const { client } = handle;

  try {
    const tools = await handle.listTools();
    const initialPrompt = buildInitialPrompt({
      userPrompt: withImageHint(request),
      tools,
    });

    if (!useFakeResponses) {
      yield { type: 'thought', text: `Using ${provider.label} web tool...` };
    }

    let windowId: string | undefined;
    let prompt = initialPrompt;
    let turn = 0;

    while (turn < maxTurns) {
      const response = useFakeResponses
        ? { text: fakeResponses?.[turn], windowId }
        : await resolveResponseText({
            client,
            providerId: provider.id,
            prompt,
            windowId,
            newChat: turn === 0,
            responseTimeoutMs,
            browserProfileId,
          });

      windowId = response.windowId;

      if (response.error) {
        yield { type: 'thought', text: `Web response error: ${response.error}` };
        return;
      }

      const responseText = response.text?.trim();
      if (!responseText) {
        yield {
          type: 'thought',
          text: useFakeResponses
            ? 'Fake response text missing for this turn.'
            : 'No response text received from web model.',
        };
        return;
      }

      const parsed = parseToolCallsFromText(responseText);
      if (!parsed.toolCalls.length) {
        yield { type: 'thought', text: parsed.finalText ?? responseText };
        return;
      }

      if (!useFakeResponses) {
        yield {
          type: 'thought',
          text: `Executing ${parsed.toolCalls.length} tool call(s)...`,
        };
      }

      const toolResults = await runToolCalls(client, parsed.toolCalls);
      prompt = buildToolResultPrompt({ toolResults });
      turn += 1;
    }

    yield { type: 'thought', text: 'Tool loop limit reached without final response.' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    yield { type: 'thought', text: `Provider error: ${message}` };
  } finally {
    await handle.close();
  }
}
