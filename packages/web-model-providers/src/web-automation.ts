import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import type { ProviderConfig } from './types';
import { executeBrowserScript, invokeCustomTool } from './tool-runner';

const DEFAULT_TIMEOUT_MS = 60000;
const POLL_INTERVAL_MS = 1000;

const unwrapInvokeResult = (parsed: any): any => {
  if (!parsed || typeof parsed !== 'object') return parsed;
  if (parsed.result !== undefined) return parsed.result;
  return parsed;
};

export type SendPromptResult = {
  windowId?: string;
  responseText?: string;
};

export const sendPrompt = async (params: {
  client: Client;
  provider: ProviderConfig;
  prompt: string;
  windowId?: string;
  newChat?: boolean;
  browserProfileId?: string;
  responseTimeoutMs?: number;
}): Promise<SendPromptResult> => {
  const { client, provider, prompt, newChat, responseTimeoutMs, browserProfileId } = params;
  let windowId = params.windowId;

  if (newChat) {
    const newChatResult = await invokeCustomTool(
      client,
      provider.toolId,
      {
        action: 'new_chat',
        ...(windowId ? { windowId } : {}),
        ...(browserProfileId ? { browserProfileId } : {}),
      },
      `Open ${provider.label} new chat`
    );
    const output = unwrapInvokeResult(newChatResult?.parsed);
    if (output?.windowId) {
      windowId = output.windowId as string;
    }
  }

  const payload: Record<string, unknown> = {
    action: provider.sendAction,
    prompt,
    ...(windowId ? { windowId } : {}),
    ...(browserProfileId ? { browserProfileId } : {}),
  };

  if (provider.supportsInlineResponse) {
    payload.waitForResponse = true;
    payload.responseTimeoutMs = responseTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  const invokeResult = await invokeCustomTool(
    client,
    provider.toolId,
    payload,
    `Send ${provider.label} prompt`
  );
  const output = unwrapInvokeResult(invokeResult?.parsed);

  if (output?.windowId) {
    windowId = output.windowId as string;
  }

  const responseText =
    provider.supportsInlineResponse && output?.data?.response
      ? String(output.data.response)
      : undefined;

  return { windowId, responseText };
};

const buildResponseScript = (provider: ProviderConfig, ignoreText?: string): string => {
  const selectors = JSON.stringify(provider.responseSelectors);
  const loadingSelectors = JSON.stringify(provider.loadingSelectors);
  const ignore = ignoreText ? JSON.stringify(ignoreText) : 'null';

  return `(() => {
  const responseSelectors = ${selectors};
  const loadingSelectors = ${loadingSelectors};
  const ignoreText = ${ignore};

  const matches = [];
  for (const selector of responseSelectors) {
    try {
      const nodes = Array.from(document.querySelectorAll(selector));
      if (nodes.length) {
        matches.push(...nodes);
      }
    } catch {
      // ignore invalid selectors
    }
  }

  const normalize = value => String(value || '').trim().replace(/\\s+/g, ' ');
  const ignoreNormalized = ignoreText ? normalize(ignoreText) : null;
  const texts = matches
    .map(node => (node.innerText || node.textContent || '').trim())
    .filter(text => text.length > 0)
    .filter(text => !ignoreNormalized || normalize(text) !== ignoreNormalized);

  const text = texts.length ? texts[texts.length - 1] : '';
  const isLoading = loadingSelectors.some(selector => {
    try {
      return Boolean(document.querySelector(selector));
    } catch {
      return false;
    }
  });

  return { text, isLoading, count: matches.length };
})();`;
};

export const waitForResponse = async (params: {
  client: Client;
  provider: ProviderConfig;
  windowId: string;
  timeoutMs?: number;
  ignoreText?: string;
}): Promise<{ text?: string; error?: string }> => {
  const { client, provider, windowId } = params;
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const script = buildResponseScript(provider, params.ignoreText);
    const result = await executeBrowserScript(
      client,
      windowId,
      script,
      `Check ${provider.label} response`
    );
    const parsed = result?.parsed as
      | { text?: string; isLoading?: boolean; result?: unknown }
      | undefined;
    const payload =
      parsed && typeof parsed === 'object' && 'result' in parsed ? (parsed as any).result : parsed;

    const text =
      payload && typeof payload === 'object' && typeof (payload as any).text === 'string'
        ? String((payload as any).text).trim()
        : undefined;
    const isLoading =
      payload && typeof payload === 'object' && typeof (payload as any).isLoading === 'boolean'
        ? Boolean((payload as any).isLoading)
        : false;

    if (text && !isLoading) {
      return { text };
    }

    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  return { error: 'Response timeout' };
};
