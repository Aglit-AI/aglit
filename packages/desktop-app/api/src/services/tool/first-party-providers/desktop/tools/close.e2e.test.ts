/**
 * E2E tests for Desktop Close Tool (p1_desktop_app)
 *
 * Tests closing applications by identifier.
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
const TEST_APP = (() => {
  if (process.platform === 'darwin') {
    return { appId: 'com.apple.TextEdit', appName: 'TextEdit' };
  }
  if (process.platform === 'win32') {
    return { appName: 'notepad.exe' };
  }
  return { appName: 'xterm' };
})();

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
      throw new Error('Server not available - start with pnpm run dev.');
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
      throw new Error(`Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'should close an app by identifier',
    async () => {
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = generateSessionId();
      const appArgs = TEST_APP.appId ? { appId: TEST_APP.appId } : { appName: TEST_APP.appName };
      const resolvedAppId = TEST_APP.appId ?? TEST_APP.appName;
      if (!resolvedAppId) {
        throw new Error('No test app configured for this platform');
      }

      // Open app
      console.log('   Opening app...');
      await harness.executeTool(
        'p1_desktop',
        {
          action: 'open',
          ...appArgs,
        },
        agentId,
        { sessionId }
      );

      await sleep(2000);

      // Close app
      console.log('   Closing app...');
      const closeResult = await harness.executeTool(
        'p1_desktop',
        { action: 'close', appId: resolvedAppId },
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
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = generateSessionId();
      const appArgs = TEST_APP.appId ? { appId: TEST_APP.appId } : { appName: TEST_APP.appName };
      const resolvedAppId = TEST_APP.appId ?? TEST_APP.appName;
      if (!resolvedAppId) {
        throw new Error('No test app configured for this platform');
      }

      // Open app
      console.log('   Opening app...');
      await harness.executeTool(
        'p1_desktop',
        {
          action: 'open',
          ...appArgs,
        },
        agentId,
        { sessionId }
      );

      await sleep(2000);

      // View to get windowId
      const viewResult = await harness.executeTool(
        'p1_desktop',
        { action: 'view', ...appArgs },
        agentId,
        { sessionId }
      );

      const windowId = harness.extractWindowId(viewResult);
      if (!windowId) {
        throw new Error('No windowId available for window-specific close');
      }

      console.log(`   Closing window ${windowId}...`);
      const closeResult = await harness.executeTool(
        'p1_desktop',
        {
          action: 'close',
          appId: resolvedAppId,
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
      if (!serverAvailable || !agentId) {
        throw new Error('Server or test agent unavailable');
      }

      const sessionId = generateSessionId();
      const appArgs = TEST_APP.appId ? { appId: TEST_APP.appId } : { appName: TEST_APP.appName };

      // Open app
      await harness.executeTool(
        'p1_desktop',
        { action: 'open', ...appArgs },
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
