import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertStandardIds,
  cleanupHarnessWithTimeout,
  closeTrackedTabs,
  invokeCustomTool,
  trackTabId,
} from '../shared/genai-e2e-helpers.js';

const harness = new TestHarness();
const TOOL_ID = 'custom_web_grok';
const SESSION_ID = `grok-video-from-file-e2e-${Date.now().toString(36)}`;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const resolveStartImagePath = (): string => {
  const explicit = process.env.START_IMAGE_PATH;
  const candidates = [
    explicit,
    path.resolve(__dirname, '../custom_web_gemini/test_blue_square.png'),
    path.resolve(process.cwd(), 'packages/types/assets/branding/icon-source.png'),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    'No start image found. Set START_IMAGE_PATH or ensure test_blue_square.png exists.'
  );
};

async function main(): Promise<void> {
  console.log('🧪 custom_web_grok video-from-file E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Grok Video From File E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', TOOL_ID],
  });
  const tabIds = new Set<string>();
  const startImagePath = resolveStartImagePath();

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

    const imagine = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: TOOL_ID,
      payload: {
        action: 'imagine',
        prompt:
          'Use the provided start image exactly and generate a short 4-second looping video with gentle cinematic motion.',
        fileAssetPaths: [startImagePath],
        ...(login.tabId ? { tabId: login.tabId } : {}),
      },
    });
    trackTabId(tabIds, imagine);
    assertStandardIds(imagine, 'imagine');
    if (imagine.error) {
      throw new Error(`imagine returned error: ${JSON.stringify(imagine)}`);
    }
    if (!Array.isArray(imagine.attachments) || imagine.attachments.length === 0) {
      throw new Error(`imagine missing downloaded video: ${JSON.stringify(imagine)}`);
    }
    for (const attachmentPath of imagine.attachments) {
      if (typeof attachmentPath !== 'string' || !attachmentPath.trim()) {
        throw new Error(`attachment path invalid: ${JSON.stringify(imagine.attachments)}`);
      }
      if (!fs.existsSync(attachmentPath)) {
        throw new Error(`attachment missing on disk: ${attachmentPath}`);
      }
    }

    console.log('✅ Grok generated and downloaded video from start image');
    console.log(`   source=${startImagePath}`);
    console.log(`   attachments=${imagine.attachments.join(', ')}`);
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
