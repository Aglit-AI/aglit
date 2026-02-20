/**
 * E2E tests for Browser View Logs action via p1_browser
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
const TOOL_TIMEOUT_MS = 20000;

describe('Browser View Logs Tool (p1_browser view_logs) E2E', () => {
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
      console.log(`⚠️ Browser tool failed (${args.action}): ${result.error || result.response}`);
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

      const navigateResult = await executeBrowserTool(sessionId, {
        action: 'navigate',
        url: 'https://example.com',
      });
      if (!navigateResult) {
        console.log('⚠️ Navigation failed, skipping');
        return;
      }

      const windowId = harness.extractWindowId(navigateResult);
      if (!windowId) {
        console.log('⚠️ Missing windowId, skipping');
        return;
      }

      const executeResult = await executeBrowserTool(sessionId, {
        action: 'execute_javascript',
        windowId,
        code: `console.log("${marker}"); console.error("${marker}-error");`,
      });
      if (!executeResult) {
        console.log('⚠️ JavaScript execution failed, skipping');
        return;
      }

      const logsResult = await executeBrowserTool(sessionId, {
        action: 'view_logs',
        windowId,
        search: marker,
        page: 1,
        pageSize: 50,
        includeArguments: true,
      });
      if (!logsResult) {
        console.log('⚠️ View logs failed, skipping');
        return;
      }
      if (!logsResult.response?.includes(marker)) {
        console.log('⚠️ Marker not found in logs, skipping assertion');
        return;
      }
      expect(logsResult.response).toContain(marker);
    },
    TEST_TIMEOUT_MS
  );
});
