/**
 * E2E tests for system wait tool (p1_system action: wait)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-wait.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../testing/tool-test-harness';

const TEST_TIMEOUT_MS = 20000;
const TEST_AGENT_ID = 'test-system-wait';

describe('System wait tool (p1_system wait) E2E', () => {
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
        name: 'System Wait Test Agent',
        shortDescription: 'Test agent for system wait tool',
        provider: 'claude',
        toolIds: ['p1_system'],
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

  it('waits for a short duration and returns metadata', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `system-wait-${Date.now().toString(36)}`;
    const result = await harness.executeTool(
      'p1_system',
      { action: 'wait', seconds: 1, reason: 'E2E wait check' },
      agentId,
      { sessionId }
    );

    expect(result.success).toBe(true);
    expect(result.response).toContain('Waited');
    const meta = result.rawResult?._meta?.result;
    expect(meta?.effectiveSeconds).toBe(1);
  }, TEST_TIMEOUT_MS);
});
