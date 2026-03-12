import { TestHarness } from '@aglit-ai/testing';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_suno';
const SESSION_ID = `suno-simple-e2e-${Date.now().toString(36)}`;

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

function assertIds(value: any, label: string): void {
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
}

async function main(): Promise<void> {
  console.log('🧪 custom_web_suno simplified E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Suno Simplified E2E',
    toolIds: ['p1_custom', 'p1_browser', TOOL_ID],
  });

  try {
    const open = await invoke(agent.id, { action: 'open' });
    assertIds(open, 'open');

    const login = await invoke(agent.id, {
      action: 'login_with_google',
      ...(open.tabId ? { tabId: open.tabId } : {}),
    });
    assertIds(login, 'login_with_google');
    if (typeof login.response !== 'string') {
      throw new Error(`login_with_google missing response: ${JSON.stringify(login)}`);
    }

    const send = await invoke(agent.id, {
      action: 'send_message',
      prompt: 'Generate a short 8-second synth loop in A minor',
      ...(login.tabId || open.tabId ? { tabId: login.tabId || open.tabId } : {}),
    });
    if (send.error && send.error !== 'not_logged_in') {
      throw new Error(`send_message unexpected error: ${JSON.stringify(send)}`);
    }
    if (!send.error && typeof send.response !== 'string') {
      throw new Error(`send_message missing response: ${JSON.stringify(send)}`);
    }
    if (!Array.isArray(send.attachments)) {
      throw new Error(`send_message missing attachments array: ${JSON.stringify(send)}`);
    }
    assertIds(send, 'send_message');

    console.log('✅ open/login_with_google/send_message contract works');
    if (send.error === 'not_logged_in') {
      console.log('ℹ️ send_message returned not_logged_in as expected for signed-out session');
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
