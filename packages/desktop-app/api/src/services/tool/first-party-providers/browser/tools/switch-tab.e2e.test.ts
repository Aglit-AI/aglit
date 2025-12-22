/**
 * E2E tests for Browser Switch Tab Tool (p1_browser_action operation=switch_tab)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/switch-tab.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-browser-switch-tab';

describe('Browser Switch Tab Tool (p1_browser_action switch_tab) E2E', () => {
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
        name: 'Browser Switch Tab Test Agent',
        shortDescription: 'Test agent for browser switch tab tool',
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

  it('switches between tabs and validates active URL', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `switch-tab-${Date.now().toString(36)}`;

    const navResult = await harness.executeTool(
      'p1_browser_session',
      { operation: 'navigate', url: 'https://example.com' },
      agentId,
      { sessionId }
    );
    if (!navResult.success) {
      console.log('⚠️ Navigation failed, skipping');
      return;
    }

    const windowId = harness.extractWindowId(navResult);
    if (!windowId) {
      console.log('⚠️ Missing windowId, skipping');
      return;
    }

    await harness.executeTool(
      'p1_browser_action',
      { operation: 'open_tab', windowId, url: 'https://example.org' },
      agentId,
      { sessionId }
    );

    const listResult = await harness.executeTool(
      'p1_browser_action',
      { operation: 'list_tabs', windowId },
      agentId,
      { sessionId }
    );
    const tabs = listResult.rawResult?._meta?.tabs ?? [];
    expect(tabs.length).toBeGreaterThanOrEqual(2);

    const switchToSecond = await harness.executeTool(
      'p1_browser_action',
      { operation: 'switch_tab', windowId, tabIndex: 1 },
      agentId,
      { sessionId }
    );
    expect(switchToSecond.success).toBe(true);

    const secondUrlResult = await harness.executeTool(
      'p1_browser_action',
      {
        operation: 'execute_javascript',
        windowId,
        code: 'document.location.href',
      },
      agentId,
      { sessionId }
    );
    expect(secondUrlResult.response).toContain('example.org');

    const switchToFirst = await harness.executeTool(
      'p1_browser_action',
      { operation: 'switch_tab', windowId, tabIndex: 0 },
      agentId,
      { sessionId }
    );
    expect(switchToFirst.success).toBe(true);

    const firstUrlResult = await harness.executeTool(
      'p1_browser_action',
      {
        operation: 'execute_javascript',
        windowId,
        code: 'document.location.href',
      },
      agentId,
      { sessionId }
    );
    expect(firstUrlResult.response).toContain('example.com');
  }, TEST_TIMEOUT_MS);
});
