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
const TOOL_ID = 'custom_web_gemini';
const SESSION_ID = `gemini-media-e2e-${Date.now().toString(36)}`;

async function main(): Promise<void> {
  console.log('🧪 custom_web_gemini media E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Gemini Media E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();

  try {
    const login = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: { action: 'login_with_google' },
    });
    trackTabId(tabIds, login);
    assertStandardIds(login, 'login_with_google');

    const send = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: {
        action: 'send_message',
        prompt:
          'Generate one clean image of a smiling potato icon on a white background and return the final image.',
        ...(login.tabId ? { tabId: login.tabId } : {}),
      },
    });
    trackTabId(tabIds, send);
    assertStandardIds(send, 'send_message');
    if (send.error) {
      throw new Error(`send_message returned error: ${JSON.stringify(send)}`);
    }
    if (!Array.isArray(send.attachments) || send.attachments.length === 0) {
      throw new Error(`send_message missing image download: ${JSON.stringify(send)}`);
    }
    for (const attachmentPath of send.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`attachment path invalid: ${JSON.stringify(send.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`attachment missing on disk: ${attachmentPath}`);
      }
    }

    console.log('✅ Gemini generated and downloaded image');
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
