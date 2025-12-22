/**
 * E2E tests for system execute tools (p1_system_execute_tools)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-execute-tools.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 30000;
const TEST_AGENT_ID = 'test-system-execute-tools';

describe('System execute tools (p1_system_execute_tools) E2E', () => {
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
        toolIds: ['p1_system_execute_tools', 'p1_system_wait', 'p1_system_list_tools'],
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

  it('executes multiple tools in parallel', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `system-execute-${Date.now().toString(36)}`;
    const result = await harness.executeTool(
      'p1_system_execute_tools',
      {
        tools: [
          { toolName: 'p1_system_wait', parameters: { seconds: 1 } },
          { toolName: 'p1_system_list_tools', parameters: {} },
        ],
      },
      agentId,
      { sessionId }
    );

    expect(result.success).toBe(true);
    const summary = result.rawResult?._meta?.result;
    expect(summary?.successCount).toBeGreaterThan(0);
    expect(summary?.results?.length).toBe(2);
  }, TEST_TIMEOUT_MS);
});
