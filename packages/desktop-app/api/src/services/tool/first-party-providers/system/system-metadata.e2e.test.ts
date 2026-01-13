/**
 * E2E tests for system metadata tools (p1_tool list, p1_desktop list)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-metadata.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-system-metadata';

describe('System metadata tools E2E', () => {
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
        name: 'System Metadata Test Agent',
        shortDescription: 'Test agent for system metadata tools',
        provider: 'claude',
        toolIds: ['p1_tool', 'p1_desktop', 'p1_chat'],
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
    'lists tools and supports provider filtering',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-list-tools-${Date.now().toString(36)}`;

      const listResult = await harness.executeTool('p1_tool', { action: 'list' }, agentId, {
        sessionId,
      });
      expect(listResult.success).toBe(true);

      const allTools = listResult.rawResult?._meta?.result?.tools ?? [];
      expect(allTools.length).toBeGreaterThan(0);
      expect(allTools.some((tool: any) => tool?.name === 'p1_tool')).toBe(true);

      const filtered = await harness.executeCustomTool(
        'p1_tool',
        { action: 'list', provider: 'p1_browser' },
        agentId,
        { sessionId }
      );
      expect(filtered.success).toBe(true);
      const filteredTools = filtered.rawResult?._meta?.result?.tools ?? [];
      expect(filteredTools.some((tool: any) => tool?.name === 'p1_browser')).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'returns desktop window metadata',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-live-streams-${Date.now().toString(36)}`;
      const streamsResult = await harness.executeTool(
        'p1_desktop',
        { action: 'list', appId: 'all' },
        agentId,
        { sessionId }
      );

      expect(streamsResult.success).toBe(true);
      const windows = streamsResult.rawResult?._meta?.result?.windows;
      expect(Array.isArray(windows)).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'returns chat configuration for a specific agent',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-chat-config-${Date.now().toString(36)}`;
      const result = await harness.executeTool(
        'p1_chat',
        { action: 'get_config', agentId },
        agentId,
        { sessionId }
      );

      expect(result.success).toBe(true);
      const config = result.rawResult?._meta?.result;
      expect(config).toBeTruthy();
    },
    TEST_TIMEOUT_MS
  );
});
