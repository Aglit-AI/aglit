import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import {
  assertStandardIds,
  cleanupHarnessWithTimeout,
  closeTrackedTabs,
  invokeCustomTool,
  trackTabId,
} from '../shared/genai-e2e-helpers.js';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_suno';
const SESSION_ID = `suno-submit-only-e2e-${Date.now().toString(36)}`;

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
        loginTimeoutMs: 120000,
        ...(currentTabId ? { tabId: currentTabId } : {}),
      },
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
    await new Promise<void>(resolve => setTimeout(resolve, 1500));
  }

  throw new Error(
    `login_with_google did not complete after retries. ` +
      `If this account needs credentials, set SUNO_GOOGLE_EMAIL and SUNO_GOOGLE_PASSWORD in env. ` +
      `last=${JSON.stringify(lastLogin)}`
  );
};

async function main(): Promise<void> {
  console.log('🧪 custom_web_suno submit-only E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Suno Submit Only E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();

  try {
    const login = await ensureSunoLogin({
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });

    const send = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: {
        action: 'send_message',
        prompt: 'Generate a short 8-second instrumental lo-fi beat and return downloadable audio.',
        ...(login.tabId ? { tabId: login.tabId } : {}),
      },
    });
    trackTabId(tabIds, send);
    assertStandardIds(send, 'send_message');
    if (send.error) {
      throw new Error(`send_message returned error: ${JSON.stringify(send)}`);
    }
    if (!Array.isArray(send.attachments) || send.attachments.length === 0) {
      throw new Error(`send_message missing downloaded audio: ${JSON.stringify(send)}`);
    }
    for (const attachmentPath of send.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`attachment path invalid: ${JSON.stringify(send.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`attachment missing on disk: ${attachmentPath}`);
      }
    }

    console.log('✅ Suno generated and downloaded audio');
    console.log(`   attachments=${send.attachments.join(', ')}`);
  } finally {
    await closeTrackedTabs({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });
    await cleanupHarnessWithTimeout({ harness });
  }
}

main().catch(async error => {
  console.error('❌ E2E failed:', error);
  await cleanupHarnessWithTimeout({ harness });
  process.exit(1);
});
