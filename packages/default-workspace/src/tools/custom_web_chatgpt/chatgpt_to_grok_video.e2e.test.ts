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
const GROK_TOOL_ID = 'custom_web_grok';
const SESSION_ID = `grok-style-animation-video-e2e-${Date.now().toString(36)}`;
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
  console.log('🧪 grok style+animation video E2E');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    throw new Error('Server not available. Start with pnpm run dev');
  }

  const agent = await harness.createTestAgent({
    name: 'Grok Style Animation Video E2E',
    toolIds: ['p1_custom', 'p1_browser', 'p1_system', GROK_TOOL_ID],
  });
  const tabIds = new Set<string>();
  const sourceImagePath = resolveSourceImagePath();

  try {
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
          'Use the provided start image as the subject. First apply a strong stylized remix with bold color and clean composition, then animate it into a short seamless looping background video with gentle cinematic motion.',
        startImageFilePath: sourceImagePath,
        imagineType: 'video',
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

    console.log('✅ Grok style+animation video pipeline passed');
    console.log(`   sourceImage=${sourceImagePath}`);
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
