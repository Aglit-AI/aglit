import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';

export const stripExecutionIdSuffix = (text: string): string =>
  text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');

const parseJsonPayload = (text: string): any => {
  const cleaned = stripExecutionIdSuffix(String(text || '')).trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return { response: cleaned };
  }
};

const parseResultText = (text: string): any => {
  const parsed = parseJsonPayload(text);
  if (
    parsed &&
    typeof parsed === 'object' &&
    parsed.result &&
    typeof parsed.result === 'object'
  ) {
    return parsed.result;
  }
  if (typeof parsed === 'string') {
    try {
      return JSON.parse(stripExecutionIdSuffix(parsed));
    } catch {
      return { response: parsed };
    }
  }
  return parsed;
};

const extractToolExecutionId = (text: string): string | undefined => {
  const direct = text.match(/^\s*Tool execution ID:\s*([0-9a-f-]{36})\s*$/im);
  if (direct?.[1]) return direct[1];
  const inline = text.match(/^\s*tool_execution_id:\s*([0-9a-f-]{36})\s*$/im);
  return inline?.[1];
};

const extractToolUseFilePath = (waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined => {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) return metaPath.trim();
  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const match = responseText.match(/toolUseFile:\s*(.+)/i);
  return match?.[1]?.trim();
};

export async function waitForDeferredToolResult(params: {
  harness: TestHarness;
  agentId: string;
  sessionId: string;
  toolExecutionId: string;
  waitSeconds?: number;
  timeoutMs?: number;
}): Promise<any> {
  const waitResult = await params.harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: params.waitSeconds ?? 300,
      tool_execution_id: params.toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    params.agentId,
    {
      timeout: params.timeoutMs ?? 360_000,
      sessionId: params.sessionId,
      reason: `Wait for deferred custom tool execution ${params.toolExecutionId}`,
    }
  );
  if (!waitResult.success) {
    throw new Error(
      waitResult.error || waitResult.response || `wait failed for ${params.toolExecutionId}`
    );
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${params.toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const deferredText = record?.response?.content?.find?.((entry: any) => entry?.type === 'text')
    ?.text;
  if (typeof deferredText !== 'string') {
    throw new Error(`Deferred tool output missing text for ${params.toolExecutionId}`);
  }
  return parseResultText(deferredText);
}

export async function invokeCustomTool(params: {
  harness: TestHarness;
  agentId: string;
  sessionId: string;
  toolId: string;
  payload: Record<string, unknown>;
  timeoutMs?: number | null;
}): Promise<any> {
  const result = await params.harness.executeTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: params.toolId,
      payload: params.payload,
    } as any,
    params.agentId,
    {
      timeout: params.timeoutMs ?? null,
      sessionId: params.sessionId,
    }
  );
  if (!result.success) {
    const deferredExecutionId = extractToolExecutionId(String(result.error || ''));
    if (deferredExecutionId) {
      return waitForDeferredToolResult({
        harness: params.harness,
        agentId: params.agentId,
        sessionId: params.sessionId,
        toolExecutionId: deferredExecutionId,
      });
    }
    throw new Error(result.error || `invoke failed: ${JSON.stringify(params.payload)}`);
  }

  const parsed = parseResultText(
    result.rawResult?.content?.find?.((entry: any) => entry?.type === 'text')?.text ||
      result.response
  );
  const deferredExecutionId = extractToolExecutionId(String(parsed?.response || ''));
  if (deferredExecutionId) {
    return waitForDeferredToolResult({
      harness: params.harness,
      agentId: params.agentId,
      sessionId: params.sessionId,
      toolExecutionId: deferredExecutionId,
    });
  }
  return parsed;
}

export const trackTabId = (tabIds: Set<string>, value: any): void => {
  if (value && typeof value.tabId === 'string' && value.tabId.trim()) {
    tabIds.add(value.tabId.trim());
  }
};

export async function closeTrackedTabs(params: {
  harness: TestHarness;
  agentId: string;
  sessionId: string;
  tabIds: Set<string>;
}): Promise<void> {
  const closeTimeoutMs = 25_000;
  for (const tabId of params.tabIds) {
    try {
      await Promise.race([
        params.harness.executeTool(
          'p1_browser',
          {
            action: 'close_tab',
            tabId,
          } as any,
          params.agentId,
          {
            timeout: 20_000,
            sessionId: params.sessionId,
          }
        ),
        new Promise<void>(resolve => setTimeout(resolve, closeTimeoutMs)),
      ]);
    } catch {
      // best-effort cleanup
    }
  }
}

export async function cleanupHarnessWithTimeout(params: {
  harness: TestHarness;
  timeoutMs?: number;
}): Promise<void> {
  const timeoutMs = Math.max(5_000, params.timeoutMs ?? 45_000);
  await Promise.race([
    params.harness.cleanup(),
    new Promise<void>(resolve => setTimeout(resolve, timeoutMs)),
  ]);
}

export const assertStandardIds = (value: any, label: string): void => {
  if (!value || typeof value !== 'object') {
    throw new Error(`${label} missing output object`);
  }
  if (typeof value.appId !== 'string' || value.appId.length === 0) {
    throw new Error(`${label} missing appId: ${JSON.stringify(value)}`);
  }
  if (typeof value.tabId !== 'string') {
    throw new Error(`${label} missing tabId: ${JSON.stringify(value)}`);
  }
  if (typeof value.windowId !== 'string') {
    throw new Error(`${label} missing windowId: ${JSON.stringify(value)}`);
  }
};
