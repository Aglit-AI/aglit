/**
 * E2E tests for system task tool (p1_system_task)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config tests/integration/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/system-task.e2e.test.ts --runInBand
 */

import { TestHarness } from '../../../../../../../../tests/integration/helpers/tool-test-harness';

const TEST_TIMEOUT_MS = 60000;
const TEST_AGENT_ID = 'test-system-task';

describe('System task tool (p1_system_task) E2E', () => {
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
        name: 'System Task Test Agent',
        shortDescription: 'Test agent for system task tool',
        provider: 'claude',
        toolIds: ['p1_system_task'],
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

  it('creates, updates, lists, clones, and deletes a task', async () => {
    if (!serverAvailable || !agentId) return;

    const sessionId = `system-task-${Date.now().toString(36)}`;

    const createResult = await harness.executeTool(
      'p1_system_task',
      {
        action: 'create',
        name: `E2E Task ${Date.now()}`,
        description: 'Created by system task e2e test',
        status: 'enabled',
      },
      agentId,
      { sessionId }
    );
    expect(createResult.success).toBe(true);
    const createdTask = createResult.rawResult?._meta?.result?.task;
    const taskId = createdTask?.id;
    expect(typeof taskId).toBe('string');

    const updateResult = await harness.executeTool(
      'p1_system_task',
      {
        action: 'update',
        taskId,
        description: 'Updated by e2e test',
        status: 'paused',
      },
      agentId,
      { sessionId }
    );
    expect(updateResult.success).toBe(true);

    const listResult = await harness.executeTool(
      'p1_system_task',
      { action: 'list' },
      agentId,
      { sessionId }
    );
    expect(listResult.success).toBe(true);

    const cloneResult = await harness.executeTool(
      'p1_system_task',
      { action: 'clone', cloneFrom: taskId },
      agentId,
      { sessionId }
    );
    expect(cloneResult.success).toBe(true);
    const clonedTask = cloneResult.rawResult?._meta?.result?.task;
    const clonedTaskId = clonedTask?.id;

    const deleteResult = await harness.executeTool(
      'p1_system_task',
      { action: 'delete', taskId },
      agentId,
      { sessionId }
    );
    expect(deleteResult.success).toBe(true);

    if (typeof clonedTaskId === 'string') {
      await harness.executeTool(
        'p1_system_task',
        { action: 'delete', taskId: clonedTaskId },
        agentId,
        { sessionId }
      );
    }
  }, TEST_TIMEOUT_MS);
});
