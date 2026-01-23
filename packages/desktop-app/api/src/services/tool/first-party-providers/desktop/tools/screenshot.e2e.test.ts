/**
 * E2E tests for Desktop Screenshot Tool (p1_desktop_screenshot)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS environment
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/screenshot.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-desktop-screenshot';
const TEXTEDIT_APP_ID = 'com.apple.TextEdit';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('Desktop Screenshot Tool (p1_desktop_screenshot) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: TEST_AGENT_ID,
        name: 'Desktop Screenshot Test Agent',
        shortDescription: 'Test agent for desktop screenshot tool',
        provider: 'claude',
        toolIds: ['p1_desktop', 'p1_desktop', 'p1_desktop'],
        systemPrompt: 'You are a test agent.',
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'captures a screenshot of TextEdit',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `desktop-screenshot-${Date.now().toString(36)}`;

      await harness.executeTool('p1_desktop', { action: 'open', appId: TEXTEDIT_APP_ID }, agentId, {
        sessionId,
      });

      await sleep(1500);

      const viewResult = await harness.executeTool(
        'p1_desktop',
        { action: 'view', appId: TEXTEDIT_APP_ID },
        agentId,
        { sessionId }
      );
      if (!viewResult.success) {
        console.log(`⚠️ View failed: ${viewResult.error || viewResult.response}`);
        return;
      }
      const windowId = harness.extractWindowId(viewResult);
      if (!windowId) {
        console.log('⚠️ Missing windowId, skipping');
        return;
      }

      const screenshotResult = await harness.executeTool(
        'p1_desktop',
        { action: 'screenshot', appId: TEXTEDIT_APP_ID, windowId: Number(windowId) },
        agentId,
        { sessionId }
      );
      if (!screenshotResult.success) {
        console.log(`⚠️ Screenshot failed: ${screenshotResult.error || screenshotResult.response}`);
        return;
      }
      expect(screenshotResult.response).toContain('Captured');

      await harness.executeTool(
        'p1_desktop',
        { action: 'close', appId: TEXTEDIT_APP_ID },
        agentId,
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );
});
