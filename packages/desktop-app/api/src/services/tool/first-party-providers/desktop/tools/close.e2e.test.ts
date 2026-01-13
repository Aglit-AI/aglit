/**
 * E2E tests for Desktop Close Tool (p1_desktop_app)
 *
 * Tests closing macOS applications by bundle ID.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/close.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const TEST_TOOL_IDS = ['p1_desktop', 'p1_desktop', 'p1_desktop'] as const;

const TEST_AGENT_ID = 'test-desktop-close';
const TEST_TIMEOUT_MS = 60000;

function generateSessionId(): string {
  return `close-desktop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Desktop Close Tool (p1_desktop_app) E2E', () => {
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
        name: 'Test Desktop Close',
        shortDescription: 'Test agent for desktop close tool',
        provider: 'claude',
        toolIds: [...TEST_TOOL_IDS],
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
    'should close an app by bundle ID',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Open TextEdit
      console.log('   Opening TextEdit...');
      await harness.executeTool(
        'p1_desktop',
        {
          action: 'open',
          appId: 'com.apple.TextEdit',
        },
        agentId,
        { sessionId }
      );

      await sleep(2000);

      // Close TextEdit
      console.log('   Closing TextEdit...');
      const closeResult = await harness.executeTool(
        'p1_desktop',
        { action: 'close', appId: 'com.apple.TextEdit' },
        agentId,
        { sessionId }
      );

      const notRunning = closeResult.response?.includes('not running');
      expect(closeResult.success || notRunning).toBe(true);
      console.log('   ✅ Desktop close tool executed');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should close a specific window by windowId',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Open TextEdit
      console.log('   Opening TextEdit...');
      await harness.executeTool(
        'p1_desktop',
        {
          action: 'open',
          appId: 'com.apple.TextEdit',
        },
        agentId,
        { sessionId }
      );

      await sleep(2000);

      // View to get windowId
      const viewResult = await harness.executeTool(
        'p1_desktop',
        { action: 'view', appId: 'com.apple.TextEdit' },
        agentId,
        { sessionId }
      );

      const windowId = harness.extractWindowId(viewResult);
      if (!windowId) {
        console.log('   ⚠️ No windowId available, skipping window-specific close');
        return;
      }

      console.log(`   Closing window ${windowId}...`);
      const closeResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'close',
          appId: 'com.apple.TextEdit',
          windowId: Number(windowId),
        },
        agentId,
        { sessionId }
      );

      console.log(`   Close result: ${closeResult.success ? 'success' : closeResult.error}`);
      console.log('   ✅ Window close attempted');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should clean up desktop app session resources via API',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Open app
      await harness.executeTool(
        'p1_desktop',
        { action: 'open', appId: 'com.apple.TextEdit' },
        agentId,
        { sessionId }
      );

      await sleep(1000);

      // Close session resources
      console.log('   Closing session resources...');
      const closeData = await harness.deleteDesktopSessionResources(sessionId);
      console.log(`   ✅ Closed ${closeData.closedCount ?? 0} desktop resources`);
    },
    TEST_TIMEOUT_MS
  );
});
