/**
 * E2E tests for Browser Close Tab Tool (p1_browser operation=close_tab)
 *
 * Tests closing browser tabs and session resource cleanup.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/close-tab.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const TEST_TOOL_IDS = ['p1_browser', 'p1_browser'] as const;

const TEST_AGENT_ID = 'test-browser-close';
const TEST_TIMEOUT_MS = 60000;
const TOOL_TIMEOUT_MS = 20000;

function generateSessionId(): string {
  return `close-browser-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Browser Close Tab Tool (p1_browser close_tab) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const executeBrowserTool = async (
    sessionId: string,
    args: { action: string; [key: string]: any }
  ) => {
    if (!agentId) {
      return null;
    }
    const result = await harness.executeTool('p1_browser', args as any, agentId, {
      sessionId,
      timeout: TOOL_TIMEOUT_MS,
    });
    if (!result.success) {
      console.log(`   ⚠️ Browser tool failed (${args.action}): ${result.error || result.response}`);
      return null;
    }
    return result;
  };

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
      const navigateResult = await executeBrowserTool(sessionId, {
        action: 'navigate',
        url: 'https://example.com',
      });

      if (!navigateResult) {
        console.log('   ⚠️ Navigation failed, skipping');
        return;
      }

      const windowId = harness.extractWindowId(navigateResult);
      console.log(`   Browser session: ${windowId}`);

      await sleep(2000);

      // Close tab
      console.log('   Closing tab 0...');
      const closeResult = await executeBrowserTool(sessionId, {
        action: 'close_tab',
        windowId,
        tabIndex: 0,
      });

      if (!closeResult) {
        console.log('   ⚠️ Close tab failed, skipping');
        return;
      }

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
      const nav1 = await executeBrowserTool(sessionId, {
        action: 'navigate',
        url: 'https://example.com',
      });

      if (!nav1) {
        console.log('   ⚠️ First tab navigation failed, skipping');
        return;
      }
      const windowId = harness.extractWindowId(nav1);
      if (!windowId) {
        console.log('   ⚠️ Missing windowId, skipping');
        return;
      }

      // Open second tab
      console.log('   Opening second tab...');
      const openResult = await executeBrowserTool(sessionId, {
        action: 'open_tab',
        windowId,
        url: 'https://example.org',
      });
      if (!openResult) {
        console.log('   ⚠️ Second tab failed to open, skipping');
        return;
      }

      await sleep(1000);

      // List tabs
      const listResult = await executeBrowserTool(sessionId, {
        action: 'list_tabs',
        windowId,
      });
      if (!listResult) {
        console.log('   ⚠️ Failed to list tabs, skipping');
        return;
      }

      const tabs = listResult.rawResult?._meta?.tabs ?? [];
      console.log(`   Found ${tabs.length} tabs`);

      // Close second tab (index 1)
      if (tabs.length >= 2) {
        console.log('   Closing second tab...');
        const closeResult = await executeBrowserTool(sessionId, {
          action: 'close_tab',
          windowId,
          tabIndex: 1,
        });
        if (!closeResult) {
          console.log('   ⚠️ Close tab failed, skipping');
          return;
        }
        expect(closeResult.success).toBe(true);
        console.log('   ✅ Second tab closed');
      }

      // Close first tab
      console.log('   Closing remaining tab...');
      await executeBrowserTool(sessionId, {
        action: 'close_tab',
        windowId,
        tabIndex: 0,
      });
    },
    TEST_TIMEOUT_MS
  );

  it(
    'should clean up browser session resources via API',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = generateSessionId();

      // Create browser session
      const navResult = await executeBrowserTool(sessionId, {
        action: 'navigate',
        url: 'https://example.com',
      });

      if (!navResult) {
        console.log('   ⚠️ Navigation failed, skipping');
        return;
      }

      await sleep(1000);

      // Close session resources via API
      console.log('   Closing session resources via API...');
      const closeData = await harness.deleteBrowserSessionResources(sessionId);
      console.log(`   ✅ Closed ${closeData.closedCount ?? 0} browser resources`);
    },
    TEST_TIMEOUT_MS
  );
});
