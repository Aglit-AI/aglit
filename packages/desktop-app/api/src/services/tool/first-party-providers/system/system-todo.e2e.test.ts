/**
 * E2E tests for system todo tool (p1_system_todo)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-todo.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-system-todo';

describe('System todo tool (p1_system_todo) E2E', () => {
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
        name: 'System Todo Test Agent',
        shortDescription: 'Test agent for system todo tool',
        provider: 'claude',
        toolIds: ['p1_system_todo'],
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

  it('adds, views, and cancels a todo item', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `system-todo-${Date.now().toString(36)}`;

    const addResult = await harness.executeTool(
      'p1_system_todo',
      { action: 'add', items: ['Review todo flow'] },
      agentId,
      { sessionId }
    );
    expect(addResult.success).toBe(true);

    const addedItems = addResult.rawResult?._meta?.result?.addedItems ?? [];
    expect(addedItems.length).toBeGreaterThan(0);
    const todoId = addedItems[0]?.id;
    expect(typeof todoId).toBe('string');

    const viewResult = await harness.executeTool(
      'p1_system_todo',
      { action: 'view' },
      agentId,
      { sessionId }
    );
    expect(viewResult.success).toBe(true);
    expect(viewResult.response).toContain('Review todo flow');

    const cancelResult = await harness.executeTool(
      'p1_system_todo',
      {
        action: 'mark_done',
        todoId,
        cancelledType: 'no_longer_needed',
        cancelledReason: 'Test cleanup',
      },
      agentId,
      { sessionId }
    );
    expect(cancelResult.success).toBe(true);
    expect(cancelResult.response).toContain('Marked todo');
  }, TEST_TIMEOUT_MS);
});
