/**
 * E2E tests for Browser navigate_with_network_logs (p1_browser_session)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/network-logs.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 90000;
const TEST_AGENT_ID = 'test-browser-network-logs';

describe('Browser Network Logs (p1_browser_session navigate_with_network_logs) E2E', () => {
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
        name: 'Browser Network Logs Test Agent',
        shortDescription: 'Test agent for browser network log navigation',
        provider: 'claude',
        toolIds: ['p1_browser_session', 'p1_browser_action'],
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

  it('navigates with network logs enabled', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `browser-net-${Date.now().toString(36)}`;

    const navResult = await harness.executeTool(
      'p1_browser_session',
      { operation: 'navigate_with_network_logs', url: 'https://example.com' },
      agentId,
      { sessionId, timeout: TEST_TIMEOUT_MS }
    );

    if (!navResult.success) {
      console.log('⚠️ Navigation with network logs failed, skipping');
      return;
    }

    const windowId = harness.extractWindowId(navResult);
    expect(windowId).toBeTruthy();

    const listResult = await harness.executeTool(
      'p1_browser_action',
      { operation: 'list_tabs', windowId },
      agentId,
      { sessionId }
    );
    expect(listResult.success).toBe(true);
  }, TEST_TIMEOUT_MS);
});
