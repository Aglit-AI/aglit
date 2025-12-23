/**
 * E2E tests for tool execution (p1_tool test action)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-execute-tools.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 30000;
const TEST_AGENT_ID = 'test-system-execute-tools';

describe('Tool execution (p1_tool test) E2E', () => {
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
        name: 'System Execute Tools Test Agent',
        shortDescription: 'Test agent for execute tools wrapper',
        provider: 'claude',
        toolIds: ['p1_tool', 'p1_system'],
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

  it('executes multiple tool tests in parallel', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `system-execute-${Date.now().toString(36)}`;
    const [waitResult, listResult] = await Promise.all([
      harness.executeTool(
        'p1_tool',
        {
          action: 'test',
          toolId: 'p1_system',
          args: { action: 'wait', seconds: 1 },
        },
        agentId,
        { sessionId }
      ),
      harness.executeTool(
        'p1_tool',
        { action: 'list' },
        agentId,
        { sessionId }
      ),
    ]);

    expect(waitResult.success).toBe(true);
    expect(listResult.success).toBe(true);
    expect(Array.isArray(listResult.rawResult?._meta?.result?.tools)).toBe(true);
  }, TEST_TIMEOUT_MS);
});
