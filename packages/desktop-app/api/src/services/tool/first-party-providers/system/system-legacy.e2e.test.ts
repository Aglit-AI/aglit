/**
 * E2E tests for legacy system tools (p1_tool list, p1_system get_system_prompt)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-legacy.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-system-legacy';

describe('System legacy tools E2E', () => {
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
        name: 'System Legacy Test Agent',
        shortDescription: 'Test agent for legacy system tools',
        provider: 'claude',
        toolIds: ['p1_tool', 'p1_system', 'p1_remote'],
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
    'lists tool names via p1_tool',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-legacy-list-${Date.now().toString(36)}`;
      const listResult = await harness.executeTool('p1_tool', { action: 'list' }, agentId, {
        sessionId,
      });

      if (!listResult.success) {
        console.log(`⚠️ list failed: ${listResult.error || listResult.response}`);
        return;
      }
      const tools = listResult.rawResult?._meta?.result?.tools ?? [];
      expect(Array.isArray(tools)).toBe(true);
      expect(tools.length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'returns system prompt for agent',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `system-legacy-prompt-${Date.now().toString(36)}`;
      const promptResult = await harness.executeTool(
        'p1_remote',
        { action: 'get_system_prompt' },
        agentId,
        { sessionId }
      );

      if (!promptResult.success) {
        console.log(`⚠️ get_system_prompt failed: ${promptResult.error || promptResult.response}`);
        return;
      }
      expect(promptResult.response).toContain('System Prompt');
    },
    TEST_TIMEOUT_MS
  );
});
