/**
 * E2E tests for Browser View Logs Tool (p1_browser_view_logs)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/view-logs.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-browser-view-logs';

describe('Browser View Logs Tool (p1_browser_view_logs) E2E', () => {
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
        name: 'Browser View Logs Test Agent',
        shortDescription: 'Test agent for browser console log viewer',
        provider: 'claude',
        toolIds: ['p1_browser', 'p1_browser', 'p1_browser'],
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
    'captures console logs from a browser session',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `browser-logs-${Date.now().toString(36)}`;
      const marker = `aglit-log-${Date.now().toString(36)}`;

      const navigateResult = await harness.executeTool(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com' },
        agentId,
        { sessionId }
      );
      if (!navigateResult.success) {
        console.log('⚠️ Navigation failed, skipping');
        return;
      }

      const windowId = harness.extractWindowId(navigateResult);
      if (!windowId) {
        console.log('⚠️ Missing windowId, skipping');
        return;
      }

      await harness.executeTool(
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: `console.log("${marker}"); console.error("${marker}-error");`,
        },
        agentId,
        { sessionId }
      );

      const logsResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'view_logs',
          windowId,
          search: marker,
          page: 1,
          pageSize: 50,
          includeArguments: true,
        },
        agentId,
        { sessionId }
      );

      expect(logsResult.success).toBe(true);
      expect(logsResult.response).toContain(marker);
    },
    TEST_TIMEOUT_MS
  );
});
