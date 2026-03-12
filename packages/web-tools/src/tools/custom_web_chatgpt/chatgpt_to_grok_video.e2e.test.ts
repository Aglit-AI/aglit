import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertStandardIds,
  closeTrackedTabs,
  invokeCustomTool,
  trackTabId,
} from '../shared/genai-e2e-helpers.js';

const harness = new TestHarness();
const CHATGPT_TOOL_ID = 'custom_web_chatgpt';
const GROK_TOOL_ID = 'custom_web_grok';
const SESSION_ID = `chatgpt-to-grok-video-e2e-${Date.now().toString(36)}`;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const resolveSourceImagePath = (): string => {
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
    'No source image found. Set START_IMAGE_PATH or ensure test_blue_square.png exists.'
  );
};

const firstExistingPath = (paths: unknown[]): string | undefined => {
  for (const entry of paths) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    if (fs.existsSync(entry)) return entry;
  }
  return undefined;
};

async function main(): Promise<void> {
  console.log('🧪 chatgpt_to_grok_video E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'ChatGPT To Grok Video E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', CHATGPT_TOOL_ID, GROK_TOOL_ID],
  });
  const tabIds = new Set<string>();
  const sourceImagePath = resolveSourceImagePath();

  try {
    const chatgptLogin = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: CHATGPT_TOOL_ID,
      payload: { action: 'login_with_google' },
    });
    trackTabId(tabIds, chatgptLogin);
    assertStandardIds(chatgptLogin, 'chatgpt.login_with_google');

    const chatgptEdit = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: CHATGPT_TOOL_ID,
      payload: {
        action: 'send_message',
        prompt:
          'Edit this image into a clean icon with transparent background, smooth edges, and neon cyan fill. Return only the final edited image.',
        fileAssetPaths: [sourceImagePath],
        ...(chatgptLogin.tabId ? { tabId: chatgptLogin.tabId } : {}),
      },
    });
    trackTabId(tabIds, chatgptEdit);
    assertStandardIds(chatgptEdit, 'chatgpt.send_message');
    if (chatgptEdit.error) {
      throw new Error(`chatgpt edit returned error: ${JSON.stringify(chatgptEdit)}`);
    }
    if (!Array.isArray(chatgptEdit.attachments) || chatgptEdit.attachments.length === 0) {
      throw new Error(`chatgpt edit missing downloaded image: ${JSON.stringify(chatgptEdit)}`);
    }
    const editedImagePath = firstExistingPath(chatgptEdit.attachments);
    if (!editedImagePath) {
      throw new Error(`chatgpt edit attachments missing on disk: ${JSON.stringify(chatgptEdit)}`);
    }

    const grokLogin = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: GROK_TOOL_ID,
      payload: { action: 'login_with_google' },
    });
    trackTabId(tabIds, grokLogin);
    assertStandardIds(grokLogin, 'grok.login_with_google');

    const grokImagine = await invokeCustomTool({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      toolId: GROK_TOOL_ID,
      payload: {
        action: 'imagine',
        prompt:
          'Use the provided start image exactly and create a short looping video with smooth cinematic motion and subtle glow.',
        fileAssetPaths: [editedImagePath],
        ...(grokLogin.tabId ? { tabId: grokLogin.tabId } : {}),
      },
    });
    trackTabId(tabIds, grokImagine);
    assertStandardIds(grokImagine, 'grok.imagine');
    if (grokImagine.error) {
      throw new Error(`grok imagine returned error: ${JSON.stringify(grokImagine)}`);
    }
    if (!Array.isArray(grokImagine.attachments) || grokImagine.attachments.length === 0) {
      throw new Error(`grok imagine missing downloaded video: ${JSON.stringify(grokImagine)}`);
    }
    const videoPath = firstExistingPath(grokImagine.attachments);
    if (!videoPath) {
      throw new Error(`grok imagine attachments missing on disk: ${JSON.stringify(grokImagine)}`);
    }

    console.log('✅ ChatGPT edit -> Grok video pipeline passed');
    console.log(`   sourceImage=${sourceImagePath}`);
    console.log(`   editedImage=${editedImagePath}`);
    console.log(`   video=${videoPath}`);
  } finally {
    await closeTrackedTabs({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });
    await harness.cleanup();
  }
}

main().catch(async error => {
  console.error('❌ FAIL:', error);
  await harness.cleanup();
  process.exit(1);
});
