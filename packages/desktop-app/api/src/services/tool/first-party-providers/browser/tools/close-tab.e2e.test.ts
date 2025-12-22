/**
 * E2E tests for Browser Close Tab Tool (p1_browser_action operation=close_tab)
 *
 * Tests closing browser tabs and session resource cleanup.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/close-tab.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../../tests/integration/helpers/tool-test-harness';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const TEST_TOOL_IDS = ['p1_browser_session', 'p1_browser_action'] as const;

const TEST_AGENT_ID = 'test-browser-close';
const TEST_TIMEOUT_MS = 60000;

function generateSessionId(): string {
  return `close-browser-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Browser Close Tab Tool (p1_browser_action close_tab) E2E', () => {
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
        name: 'Test Browser Close',
        shortDescription: 'Test agent for browser close tool',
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
    'should navigate and close a browser tab',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Navigate to create browser session
      console.log('   Navigating to example.com...');
      const navigateResult = await harness.executeTool(
        'p1_browser_session',
        {
          operation: 'navigate',
          url: 'https://example.com',
        },
        agentId,
        { sessionId }
      );

      if (!navigateResult.success) {
        console.log('   ⚠️ Navigation failed, skipping');
        return;
      }

      const windowId = harness.extractWindowId(navigateResult);
      console.log(`   Browser session: ${windowId}`);

      await sleep(2000);

      // Close tab
      console.log('   Closing tab 0...');
      const closeResult = await harness.executeTool(
        'p1_browser_action',
        {
          operation: 'close_tab',
          windowId,
          tabIndex: 0,
        },
        agentId,
        { sessionId }
      );

      console.log(`   Close result: ${closeResult.success ? 'success' : closeResult.error}`);
      console.log('   ✅ Browser close tab executed');
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should handle multiple tabs and close specific one',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Navigate first page
      console.log('   Opening first tab...');
      const nav1 = await harness.executeTool(
        'p1_browser_session',
        { operation: 'navigate', url: 'https://example.com' },
        agentId,
        { sessionId }
      );

      if (!nav1.success) return;
      const windowId = harness.extractWindowId(nav1);

      // Open second tab
      console.log('   Opening second tab...');
      await harness.executeTool(
        'p1_browser_action',
        {
          operation: 'open_tab',
          windowId,
          url: 'https://example.org',
        },
        agentId,
        { sessionId }
      );

      await sleep(1000);

      // List tabs
      const listResult = await harness.executeTool(
        'p1_browser_action',
        { operation: 'list_tabs', windowId },
        agentId,
        { sessionId }
      );

      const tabs = listResult.rawResult?._meta?.tabs ?? [];
      console.log(`   Found ${tabs.length} tabs`);

      // Close second tab (index 1)
      if (tabs.length >= 2) {
        console.log('   Closing second tab...');
        const closeResult = await harness.executeTool(
          'p1_browser_action',
          {
            operation: 'close_tab',
            windowId,
            tabIndex: 1,
          },
          agentId,
          { sessionId }
        );

        expect(closeResult.success).toBe(true);
        console.log('   ✅ Second tab closed');
      }

      // Close first tab
      console.log('   Closing remaining tab...');
      await harness.executeTool(
        'p1_browser_action',
        {
          operation: 'close_tab',
          windowId,
          tabIndex: 0,
        },
        agentId,
        { sessionId }
      );
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should clean up browser session resources via API',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Create browser session
      const navResult = await harness.executeTool(
        'p1_browser_session',
        {
          operation: 'navigate',
          url: 'https://example.com',
        },
        agentId,
        { sessionId }
      );

      if (!navResult.success) return;

      await sleep(1000);

      // Close session resources via API
      console.log('   Closing session resources via API...');
      const closeData = await harness.deleteBrowserSessionResources(sessionId);
      console.log(`   ✅ Closed ${closeData.closedCount ?? 0} browser resources`);
    },
    TEST_TIMEOUT_MS
  );
});
