import fs from 'node:fs';
import { TestHarness } from '@aglit-ai/testing';
import { assertStandardIds, invokeCustomTool, trackTabId } from '../shared/genai-e2e-helpers.js';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_suno';

const ensureSunoLogin = async (params: {
  agentId: string;
  sessionId: string;
  tabIds: Set<string>;
}): Promise<any> => {
  let currentTabId: string | undefined;
  let lastLogin: any;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const login = await invokeCustomTool({
      harness,
      agentId: params.agentId,
      sessionId: params.sessionId,
      toolId: TOOL_ID,
      payload: {
        action: 'login_with_google',
        loginTimeoutMs: 90000,
        ...(currentTabId ? { tabId: currentTabId } : {}),
      },
      timeoutMs: 150000,
    });
    trackTabId(params.tabIds, login);
    assertStandardIds(login, `login_with_google(attempt_${attempt})`);
    if (typeof login.tabId === 'string' && login.tabId.trim()) {
      currentTabId = login.tabId;
    }
    if (!login.error) return login;
    const errorText = String(login.error || '');
    if (!errorText.includes('not_logged_in')) {
      throw new Error(`login_with_google returned unexpected error: ${JSON.stringify(login)}`);
    }
    lastLogin = login;
    await new Promise<void>(resolve => setTimeout(resolve, 1200));
  }

  throw new Error(`login_with_google did not complete after retries: ${JSON.stringify(lastLogin)}`);
};

async function main(): Promise<void> {
  const available = await harness.ensureServerAvailable();
  if (!available) throw new Error('Server not available. Start with pnpm run dev');

  const agent = await harness.createTestAgent({
    name: 'Suno Live Lyrics Runner',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });

  const sessionId = `suno-live-lyrics-${Date.now().toString(36)}`;
  const tabIds = new Set<string>();
  const title = `Aglit Live ${Date.now().toString(36)}`;
  const lyrics = [
    'City lights hum under midnight rain,',
    'Silver echoes ride the subway train,',
    'Hold the skyline, breathe it in,',
    'Let the future softly begin.',
  ].join('\n');
  const style = 'synth-pop, bright female vocal, 118 bpm, crisp drums, warm bass, polished mix';

  const login = await ensureSunoLogin({
    agentId: agent.id,
    sessionId,
    tabIds,
  });

  const send = await invokeCustomTool({
    harness,
    agentId: agent.id,
    sessionId,
    toolId: TOOL_ID,
    payload: {
      action: 'send_message',
      prompt: 'Create one complete song with vocals.',
      lyrics,
      style,
      title,
      instrumental: false,
      generationTimeoutMs: 30000,
      downloadResultTimeoutMs: 10000,
      ...(login.tabId ? { tabId: login.tabId } : {}),
    },
    timeoutMs: 120000,
  });
  trackTabId(tabIds, send);

  const attachments = Array.isArray(send.attachments)
    ? send.attachments.filter((value: unknown): value is string => typeof value === 'string')
    : [];

  const existing = attachments.map((file: string) => ({ file, exists: fs.existsSync(file) }));

  console.log(
    JSON.stringify(
      {
        agentId: agent.id,
        sessionId,
        title,
        login,
        send,
        attachments: existing,
      },
      null,
      2
    )
  );
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
