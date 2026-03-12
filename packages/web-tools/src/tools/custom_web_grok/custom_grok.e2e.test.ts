import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_grok';
const SESSION_ID = `grok-simple-e2e-${Date.now().toString(36)}`;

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

async function invoke(agentId: string, payload: Record<string, unknown>): Promise<any> {
  const result = await harness.executeTool(
    'p1_custom',
    {
      action: 'invoke',
      x_aglit_tool_name: TOOL_ID,
      payload,
    } as any,
    agentId,
    {
      timeout: null,
      sessionId: SESSION_ID,
    }
  );
  if (!result.success) {
    throw new Error(result.error || `invoke failed: ${JSON.stringify(payload)}`);
  }
  return parseResult(result);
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
  if (value.error && value.error !== 'not_logged_in') {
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
    toolIds: ['p1_custom', 'p1_browser', TOOL_ID],
  });

  try {
    const open = await invoke(agent.id, { action: 'open' });
    assertStandardOutput(open, 'open');

    const login = await invoke(agent.id, {
      action: 'login_with_google',
      ...(open.tabId ? { tabId: open.tabId } : {}),
    });
    assertStandardOutput(login, 'login_with_google');

    const send = await invoke(agent.id, {
      action: 'send_message',
      prompt: 'Reply with: hello from custom_web_grok',
      ...(login.tabId || open.tabId ? { tabId: login.tabId || open.tabId } : {}),
    });
    assertStandardOutput(send, 'send_message');

    const imagine = await invoke(agent.id, {
      action: 'imagine',
      prompt: 'Create a very short video of a spinning silver cube',
      ...(send.tabId || login.tabId || open.tabId
        ? { tabId: send.tabId || login.tabId || open.tabId }
        : {}),
    });
    assertStandardOutput(imagine, 'imagine');

    console.log('✅ open/login_with_google/send_message/imagine contract works');
    if (send.error === 'not_logged_in' || imagine.error === 'not_logged_in') {
      console.log(
        'ℹ️ send_message/imagine returned not_logged_in as expected for signed-out session'
      );
    }
  } finally {
    await harness.cleanup();
  }
}

main().catch(async error => {
  console.error('❌ E2E failed:', error);
  await harness.cleanup();
  process.exit(1);
});
