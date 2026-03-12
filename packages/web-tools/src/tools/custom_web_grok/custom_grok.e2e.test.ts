import * as fs from 'fs';

import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_grok';
const SESSION_ID = `grok-simple-e2e-${Date.now().toString(36)}`;
const TOOL_WAIT_SECONDS = 300;
const TOOL_WAIT_TIMEOUT_MS = 360_000;
const TOOL_INVOKE_TIMEOUT_MS = 240_000;

const stripExecutionIdSuffix = (text: string): string =>
  text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');

const parseResult = (value: { rawResult?: any; response: string }): any => {
  const rawText =
    value.rawResult?.content?.find?.((entry: any) => entry?.type === 'text')?.text ||
    value.response;
  const cleaned = stripExecutionIdSuffix(String(rawText || '')).trim();
  try {
    const parsed = JSON.parse(cleaned);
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
  } catch {
    return { response: cleaned };
  }
};

const parseResultText = (text: string): any => {
  const cleaned = stripExecutionIdSuffix(String(text || '')).trim();
  try {
    const parsed = JSON.parse(cleaned);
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
  } catch {
    return { response: cleaned };
  }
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

async function waitForDeferredToolResult(agentId: string, toolExecutionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: TOOL_WAIT_SECONDS,
      tool_execution_id: toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    agentId,
    {
      timeout: TOOL_WAIT_TIMEOUT_MS,
      sessionId: SESSION_ID,
      reason: `Wait for deferred custom tool execution ${toolExecutionId}`,
    }
  );
  if (!waitResult.success) {
    throw new Error(
      waitResult.error || waitResult.response || `wait failed for ${toolExecutionId}`
    );
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }
  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const deferredText = record?.response?.content?.find?.(
    (entry: any) => entry?.type === 'text'
  )?.text;
  if (typeof deferredText !== 'string') {
    throw new Error(`Deferred tool output missing text for ${toolExecutionId}`);
  }
  return parseResultText(deferredText);
}

async function invoke(agentId: string, payload: Record<string, unknown>): Promise<any> {
  console.log(`➡️ ${TOOL_ID}.${String(payload.action)}`);
  const result = await harness.executeTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: TOOL_ID,
      payload,
    } as any,
    agentId,
    {
      timeout: TOOL_INVOKE_TIMEOUT_MS,
      sessionId: SESSION_ID,
    }
  );
  if (!result.success) {
    const deferredExecutionId = extractToolExecutionId(String(result.error || ''));
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(agentId, deferredExecutionId);
    }
    throw new Error(result.error || `invoke failed: ${JSON.stringify(payload)}`);
  }
  const parsed = parseResult(result);
  const deferredExecutionId = extractToolExecutionId(String(parsed?.response || ''));
  if (deferredExecutionId) {
    return await waitForDeferredToolResult(agentId, deferredExecutionId);
  }
  return parsed;
}

const trackTab = (tabIds: Set<string>, value: any): void => {
  if (value && typeof value.tabId === 'string' && value.tabId.trim()) {
    tabIds.add(value.tabId.trim());
  }
};

async function closeTrackedTabs(agentId: string, tabIds: Set<string>): Promise<void> {
  const closeTimeoutMs = 25_000;
  for (const tabId of tabIds) {
    try {
      await Promise.race([
        harness.executeTool(
          'p1_browser',
          {
            action: 'close_tab',
            tabId,
          } as any,
          agentId,
          {
            timeout: 20_000,
            sessionId: SESSION_ID,
          }
        ),
        new Promise<void>(resolve => setTimeout(resolve, closeTimeoutMs)),
      ]);
    } catch {
      // best-effort cleanup
    }
  }
}

async function cleanupHarnessWithTimeout(timeoutMs = 45_000): Promise<void> {
  const bounded = Math.max(5_000, timeoutMs);
  await Promise.race([
    harness.cleanup(),
    new Promise<void>(resolve => setTimeout(resolve, bounded)),
  ]);
}

function assertStandardOutput(value: any, label: string): void {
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
  if (!Array.isArray(value.attachments)) {
    throw new Error(`${label} missing attachments array: ${JSON.stringify(value)}`);
  }
  if (value.error && !String(value.error).includes('not_logged_in')) {
    throw new Error(`${label} unexpected error: ${JSON.stringify(value)}`);
  }
}

async function main(): Promise<void> {
  console.log('🧪 custom_web_grok simplified E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Grok Simplified E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();

  try {
    const login = await invoke(agent.id, {
      action: 'login_with_google',
    });
    trackTab(tabIds, login);
    assertStandardOutput(login, 'login_with_google');

    const send = await invoke(agent.id, {
      action: 'send_message',
      prompt: 'Reply with: hello from custom_web_grok',
      ...(login.tabId ? { tabId: login.tabId } : {}),
    });
    trackTab(tabIds, send);
    assertStandardOutput(send, 'send_message');

    const imagine = await invoke(agent.id, {
      action: 'imagine',
      prompt: 'Create a very short video of a spinning silver cube',
      ...(send.tabId || login.tabId ? { tabId: send.tabId || login.tabId } : {}),
    });
    trackTab(tabIds, imagine);
    assertStandardOutput(imagine, 'imagine');
    if (imagine.error) {
      throw new Error(`imagine returned error: ${JSON.stringify(imagine)}`);
    }
    if (!Array.isArray(imagine.attachments) || imagine.attachments.length === 0) {
      throw new Error(`imagine missing downloaded attachments: ${JSON.stringify(imagine)}`);
    }
    for (const attachmentPath of imagine.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`attachment path invalid: ${JSON.stringify(imagine.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`attachment missing on disk: ${attachmentPath}`);
      }
    }

    console.log('✅ login_with_google/send_message/imagine contract works');
    if (
      (send.error && String(send.error).includes('not_logged_in')) ||
      (imagine.error && String(imagine.error).includes('not_logged_in'))
    ) {
      console.log(
        'ℹ️ send_message/imagine returned not_logged_in as expected for signed-out session'
      );
    }
  } finally {
    await closeTrackedTabs(agent.id, tabIds);
    await cleanupHarnessWithTimeout();
  }
}

main().catch(async error => {
  console.error('❌ E2E failed:', error);
  await cleanupHarnessWithTimeout();
  process.exit(1);
});
