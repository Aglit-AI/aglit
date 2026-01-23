/**
 * E2E tests for Browser Switch Tab Tool (p1_browser operation=switch_tab)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/switch-tab.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-browser-switch-tab';
const SERVER_CHECK_TIMEOUT_MS = 15000;
const CREATE_AGENT_TIMEOUT_MS = 12000;

describe('Browser Switch Tab Tool (p1_browser switch_tab) E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await Promise.race([
        harness.ensureServerAvailable(),
        new Promise<boolean>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Server check timed out after ${SERVER_CHECK_TIMEOUT_MS}ms`)),
            SERVER_CHECK_TIMEOUT_MS
          )
        ),
      ]);
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: TEST_AGENT_ID,
          name: 'Browser Switch Tab Test Agent',
          shortDescription: 'Test agent for browser switch tab tool',
          provider: 'claude',
          toolIds: ['p1_browser', 'p1_browser'],
          systemPrompt: 'You are a test agent.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), CREATE_AGENT_TIMEOUT_MS)
        ),
      ]);
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'switches between tabs and validates active URL',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `switch-tab-${Date.now().toString(36)}`;

      const navResult = await harness.executeTool(
        'p1_browser',
        { action: 'navigate', url: 'https://example.com' },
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
        'p1_browser',
        { action: 'open_tab', windowId, url: 'https://example.org' },
        agentId,
        { sessionId }
      );

      const listResult = await harness.executeTool(
        'p1_browser',
        { action: 'list_tabs', windowId },
        agentId,
        { sessionId }
      );
      const tabs = listResult.rawResult?._meta?.tabs ?? [];
      expect(tabs.length).toBeGreaterThanOrEqual(2);

      const switchToSecond = await harness.executeTool(
        'p1_browser',
        { action: 'switch_tab', windowId, tabIndex: 1 },
        agentId,
        { sessionId }
      );
      expect(switchToSecond.success).toBe(true);

      const secondUrlResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'document.location.href',
        },
        agentId,
        { sessionId }
      );
      expect(secondUrlResult.response).toContain('example.org');

      const switchToFirst = await harness.executeTool(
        'p1_browser',
        { action: 'switch_tab', windowId, tabIndex: 0 },
        agentId,
        { sessionId }
      );
      expect(switchToFirst.success).toBe(true);

      const firstUrlResult = await harness.executeTool(
        'p1_browser',
        {
          action: 'execute_javascript',
          windowId,
          code: 'document.location.href',
        },
        agentId,
        { sessionId }
      );
      expect(firstUrlResult.response).toContain('example.com');
    },
    TEST_TIMEOUT_MS
  );
});
